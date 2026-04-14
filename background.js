// Background Service Worker - Orchestrator
// Phase 1: Passive collection (user scrolls, extension watches)
// Phase 2: Active cleaning (extension navigates + removes)

const DEFAULT_CONFIG = {
  minFollowers: 10,
  batchSize: 1,
  removeInactive: true,
  removePrivate: true,
};

const ALARM_NAME = 'tfc-next';

// --- State ---

let state = {
  phase: 'idle', // idle | collecting | processing | waiting | paused
  config: { ...DEFAULT_CONFIG },
  tabId: null,
  ownUsername: null,
  collected: [],     // usernames collected (not followed back)
  verified: [],      // usernames that passed checks (enough followers + active) — never re-check
  skippedFollowBack: 0, // count of skipped follow-back users
  queue: [],          // usernames to process during cleaning
  queueIndex: 0,
  stats: { scanned: 0, removed: 0, skipped: 0 },
  log: [],
  runId: 0,
};

// Deduplication sets (in-memory, rebuilt from state on load)
let collectedSet = new Set();
let verifiedSet = new Set();
let seenFollowBack = new Set();

// --- Persistence ---

async function saveState() {
  await chrome.storage.local.set({
    tfcState: {
      phase: state.phase,
      config: state.config,
      ownUsername: state.ownUsername,
      collected: state.collected,
      verified: state.verified,
      skippedFollowBack: state.skippedFollowBack,
      queue: state.queue,
      queueIndex: state.queueIndex,
      stats: state.stats,
      log: state.log.slice(-200),
      runId: state.runId,
    },
  });
}

async function loadState() {
  const data = await chrome.storage.local.get('tfcState');
  if (!data.tfcState) return;
  const s = data.tfcState;

  if (!Array.isArray(s.queue)) s.queue = [];
  if (!Array.isArray(s.collected)) s.collected = [];
  if (!Array.isArray(s.verified)) s.verified = [];
  if (typeof s.queueIndex !== 'number' || s.queueIndex < 0) s.queueIndex = 0;
  if (typeof s.runId !== 'number') s.runId = 0;
  if (typeof s.skippedFollowBack !== 'number') s.skippedFollowBack = 0;
  if (!['idle', 'collecting', 'processing', 'waiting', 'paused'].includes(s.phase)) {
    s.phase = 'idle';
  }
  // Merge with defaults to backfill new config fields from older saved state
  s.config = { ...DEFAULT_CONFIG, ...(s.config || {}) };
  s.config.minFollowers = clampInt(s.config.minFollowers, 1, 100000, 10);
  s.config.batchSize = clampInt(s.config.batchSize, 1, 5, 1);
  s.config.removeInactive = s.config.removeInactive !== false;
  s.config.removePrivate = s.config.removePrivate !== false;

  s.collected = s.collected.filter(isValidUsername);
  s.verified = s.verified.filter(isValidUsername);
  s.queue = s.queue.filter(isValidUsername);

  Object.assign(state, s);
  state.tabId = null;
  collectedSet = new Set(state.collected);
  verifiedSet = new Set(state.verified);
}

function clampInt(val, min, max, fallback) {
  const n = parseInt(val, 10);
  if (isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function isValidUsername(username) {
  return typeof username === 'string' && /^[A-Za-z0-9_.]{1,30}$/.test(username);
}

// --- Logging ---

function addLog(type, text) {
  const time = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
  const entry = { type, text: `[${time}] ${text}` };
  state.log.push(entry);
  if (state.log.length > 200) state.log = state.log.slice(-200);
  chrome.runtime.sendMessage({ type: 'log', entry }).catch(() => {});
  chrome.runtime.sendMessage({ type: 'stats', stats: { ...state.stats } }).catch(() => {});
}

// --- Utilities ---

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function shuffleArray(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

function isCancelled(expectedRunId) {
  return state.runId !== expectedRunId || state.phase === 'idle';
}

function broadcastCollected() {
  chrome.runtime.sendMessage({
    type: 'collected',
    count: state.collected.length,
    skipped: state.skippedFollowBack,
    verified: state.verified.length,
  }).catch(() => {});
}

// --- Tab Navigation ---

function navigateTab(url) {
  return new Promise((resolve) => {
    if (!state.tabId) { resolve(false); return; }
    let resolved = false;
    let innerTimer = null;

    const onUpdated = (tabId, changeInfo) => {
      if (tabId === state.tabId && changeInfo.status === 'complete') {
        if (resolved) return;
        resolved = true;
        chrome.tabs.onUpdated.removeListener(onUpdated);
        clearTimeout(safetyTimer);
        innerTimer = setTimeout(() => resolve(true), 1500);
      }
    };

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.update(state.tabId, { url }).catch(() => {
      if (resolved) return;
      resolved = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(safetyTimer);
      resolve(false);
    });

    const safetyTimer = setTimeout(() => {
      if (resolved) return;
      resolved = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      if (innerTimer) clearTimeout(innerTimer);
      resolve(false);
    }, 15000);
  });
}

async function sendToContent(message, timeout = 15000) {
  if (!state.tabId) return { error: 'no tab' };
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ error: 'timeout' }), timeout);
    chrome.tabs.sendMessage(state.tabId, message).then((response) => {
      clearTimeout(timer);
      resolve(response || {});
    }).catch((err) => {
      clearTimeout(timer);
      resolve({ error: err.message });
    });
  });
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ===========================================
// PHASE 1: PASSIVE COLLECTION
// ===========================================

async function startCollecting(tabId) {
  if (state.phase !== 'idle') {
    addLog('info', 'Stop current operation first.');
    return;
  }
  state.tabId = tabId;
  state.phase = 'collecting';

  // Detect username
  const detectResult = await sendToContent({ action: 'detectUsername' });
  if (detectResult.username) {
    state.ownUsername = detectResult.username;
    addLog('info', `Collecting for @${state.ownUsername}`);
  } else {
    addLog('info', 'Could not detect username. Open your Threads profile first.');
    state.phase = 'idle';
    return;
  }

  // Tell content script to start watching
  const result = await sendToContent({ action: 'startWatching', ownUsername: state.ownUsername });
  if (result.ok) {
    addLog('info', 'Watching follower modal. Scroll through your follower list now!');
  } else {
    addLog('info', 'Failed to start watcher: ' + (result.error || 'unknown'));
    state.phase = 'idle';
  }
  await saveState();
  chrome.runtime.sendMessage({ type: 'phaseChanged', phase: state.phase }).catch(() => {});
}

function stopCollecting() {
  state.phase = 'idle';
  if (state.tabId) {
    sendToContent({ action: 'stopWatching' }).catch(() => {});
  }
  addLog('info', `Collection stopped. ${state.collected.length} followers saved.`);
  saveState();
  chrome.runtime.sendMessage({ type: 'phaseChanged', phase: 'idle' }).catch(() => {});
}

// Handle incoming follower batches from content script
function handleFollowerBatch(followers) {
  let changed = false;
  for (const f of followers) {
    if (!isValidUsername(f.username)) continue;
    // Skip if already seen, collected, or verified
    if (collectedSet.has(f.username) || seenFollowBack.has(f.username) || verifiedSet.has(f.username)) continue;

    if (f.followedBack) {
      seenFollowBack.add(f.username);
      state.skippedFollowBack++;
      changed = true;
    } else {
      state.collected.push(f.username);
      collectedSet.add(f.username);
      changed = true;
    }
  }

  if (changed) {
    broadcastCollected();
    saveState();
  }
}

// ===========================================
// PHASE 2: ACTIVE CLEANING
// ===========================================

async function startCleaning(config, tabId) {
  chrome.alarms.clear(ALARM_NAME);

  if (state.phase !== 'idle') {
    addLog('info', 'Stop current operation first.');
    return;
  }

  if (state.collected.length === 0) {
    addLog('info', 'No followers collected. Use Step 1 first.');
    return;
  }

  state.config = config;
  state.tabId = tabId;
  state.stats = { scanned: 0, removed: 0, skipped: 0 };
  state.queue = [...state.collected]; // copy collected list
  shuffleArray(state.queue);
  state.queueIndex = 0;
  state.runId++;
  const myRunId = state.runId;

  addLog('info', `Started cleaning! ${state.queue.length} followers to check.`);
  addLog('info', `Threshold: < ${config.minFollowers} followers, Batch: ${config.batchSize}, Inactive check: ${config.removeInactive ? 'on' : 'off'}`);

  if (!state.ownUsername) {
    const detectResult = await sendToContent({ action: 'detectUsername' });
    if (detectResult.username) {
      state.ownUsername = detectResult.username;
    } else {
      addLog('info', 'Could not detect username. Navigate to your profile first.');
      state.phase = 'idle';
      return;
    }
  }

  state.phase = 'processing';
  await saveState();
  chrome.runtime.sendMessage({ type: 'phaseChanged', phase: 'processing' }).catch(() => {});
  processNext(myRunId);
}

async function resumeCleaning(tabId) {
  if (state.phase !== 'paused') {
    addLog('info', 'Nothing to resume.');
    return;
  }
  chrome.alarms.clear(ALARM_NAME);
  state.tabId = tabId;
  state.runId++;
  const myRunId = state.runId;
  state.phase = 'processing';
  addLog('info', `Resumed from ${state.queueIndex}/${state.queue.length}`);
  await saveState();
  chrome.runtime.sendMessage({ type: 'phaseChanged', phase: 'processing' }).catch(() => {});
  processNext(myRunId);
}

async function processNext(myRunId) {
  if (isCancelled(myRunId)) return;

  if (state.queueIndex >= state.queue.length) {
    addLog('info', 'All followers processed!');
    if (state.ownUsername) {
      await navigateTab(`https://www.threads.com/@${state.ownUsername}`);
    }
    stopCleaning();
    return;
  }

  // Process a batch of profiles
  const batchSize = state.config.batchSize || 1;
  for (let b = 0; b < batchSize; b++) {
    if (isCancelled(myRunId)) return;
    if (state.queueIndex >= state.queue.length) break;

    const username = state.queue[state.queueIndex];
    state.stats.scanned++;
    addLog('info', `[${state.queueIndex + 1}/${state.queue.length}] Visiting @${username}...`);

    const navOk = await navigateTab(`https://www.threads.com/@${username}`);
    if (isCancelled(myRunId)) return;

    if (!navOk) {
      addLog('info', `@${username}: navigation failed, skipped`);
      state.stats.skipped++;
      state.queueIndex++;
      await saveState();
      continue;
    }

    state.queueIndex++;
    await saveState();

    // Wait for page to render
    await waitMs(randomInt(2000, 3500));
    if (isCancelled(myRunId)) return;

    await processProfile(username, myRunId);
    if (isCancelled(myRunId)) return;

    chrome.runtime.sendMessage({ type: 'stats', stats: { ...state.stats } }).catch(() => {});
    broadcastCollected();
    await saveState();
  }

  // After batch: do a human action, then schedule next via alarm
  if (isCancelled(myRunId)) return;
  if (state.queueIndex >= state.queue.length) {
    addLog('info', 'All followers processed!');
    if (state.ownUsername) {
      await navigateTab(`https://www.threads.com/@${state.ownUsername}`);
    }
    stopCleaning();
    return;
  }

  addLog('info', 'Doing human browsing...');
  await doHumanAction();
  if (isCancelled(myRunId)) return;

  // Chrome MV3 minimum alarm: 1 min. Human action fills the gap; alarm triggers next batch.
  state.phase = 'waiting';
  chrome.alarms.create(ALARM_NAME, { delayInMinutes: 0.1 });
  saveState();
}

async function processProfile(username, myRunId) {
  // Check activity first (instant)
  let isInactive = false;
  let isPrivate = false;
  const activity = await sendToContent({ action: 'checkProfileActivity' }, 15000);
  if (isCancelled(myRunId)) return;

  const activityIsPrivate = activity.isPrivate === true;

  if (activityIsPrivate && state.config.removePrivate) {
    isPrivate = true;
    addLog('info', `@${username}: private profile`);
  } else if (!activityIsPrivate && activity.hasThreads === false && activity.hasReplies === false && state.config.removeInactive) {
    // Only mark as inactive if NOT a private profile — avoids removing private profiles under wrong label
    isInactive = true;
    addLog('info', `@${username}: inactive (no threads + no replies)`);
  }

  // Read follower count (skip for private profiles — not visible anyway)
  let followerCount = null;
  if (!isPrivate) {
    const profileResult = await sendToContent({ action: 'readFollowerCount' });
    if (isCancelled(myRunId)) return;
    followerCount = profileResult.followerCount;
  }

  // Decide
  if (isPrivate) {
    await tryRemove(username, 'private profile', myRunId);
  } else if (isInactive) {
    await tryRemove(username, `${followerCount ?? '?'} followers, inactive`, myRunId);
  } else if (followerCount === null || followerCount === undefined) {
    addLog('skip', `@${username}: follower count unreadable, skipped`);
    state.stats.skipped++;
  } else if (followerCount < state.config.minFollowers) {
    await tryRemove(username, `${followerCount} followers (< ${state.config.minFollowers})`, myRunId);
  } else {
    addLog('skip', `@${username}: ${followerCount} followers - kept (verified)`);
    state.stats.skipped++;
    // Add to verified list — won't be collected or re-checked in future sessions
    if (!verifiedSet.has(username)) {
      state.verified.push(username);
      verifiedSet.add(username);
    }
    // Remove from collected since it's now verified
    state.collected = state.collected.filter(u => u !== username);
    collectedSet.delete(username);
  }
}

async function tryRemove(username, reason, myRunId) {
  addLog('remove', `@${username}: ${reason} - removing...`);
  if (isCancelled(myRunId)) return;
  const removeResult = await sendToContent({ action: 'removeFollower' }, 20000);
  if (removeResult.success) {
    state.stats.removed++;
    addLog('remove', `@${username}: Successfully removed`);
    state.collected = state.collected.filter(u => u !== username);
    collectedSet.delete(username);
  } else {
    addLog('info', `@${username}: Removal failed (${removeResult.error || 'unknown'})`);
    state.stats.skipped++;
  }
}

// --- Alarm Handler ---

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM_NAME) return;

  // Always re-discover tab (handles SW restart and closed/reopened tabs)
  await loadState();
  const tabs = await chrome.tabs.query({ url: 'https://www.threads.com/*' });
  if (tabs.length > 0) {
    state.tabId = tabs[0].id;
  } else {
    addLog('info', 'Threads tab not found. Pausing.');
    state.phase = 'paused';
    await saveState();
    chrome.runtime.sendMessage({ type: 'stopped' }).catch(() => {});
    return;
  }

  if (state.phase === 'idle' || state.phase === 'paused') return;
  state.phase = 'processing';
  processNext(state.runId);
});

// --- Human Actions ---

async function doHumanAction() {
  const actions = [
    { name: 'read-thread', weight: 35 },
    { name: 'feed-scroll', weight: 20 },
    { name: 'like-followed', weight: 20 },
    { name: 'feed-reload', weight: 10 },
    { name: 'check-activity', weight: 15 },
    { name: 'visit-own-profile', weight: 5 },
    { name: 'scroll-only', weight: 5 },
  ];

  let totalWeight = actions.reduce((sum, a) => sum + a.weight, 0);
  let r = Math.random() * totalWeight;
  let chosen = actions[0].name;
  for (const a of actions) { r -= a.weight; if (r <= 0) { chosen = a.name; break; } }

  addLog('decoy', `Browsing: ${chosen}`);

  switch (chosen) {
    case 'read-thread':
      // Go to feed, scroll, click a post, read it, scroll through comments, go back
      await navigateTab('https://www.threads.com/');
      await waitMs(2000);
      await sendToContent({ action: 'humanScroll', times: randomInt(1, 3) });
      await waitMs(randomInt(1000, 2000));
      await sendToContent({ action: 'clickRandomPost' });
      await waitMs(randomInt(3000, 6000)); // "read" the post
      await sendToContent({ action: 'humanScroll', times: randomInt(2, 5) }); // scroll comments
      await waitMs(randomInt(2000, 5000)); // read comments
      // Sometimes like the post
      if (Math.random() < 0.3) {
        await sendToContent({ action: 'likeRandomPost' });
        await waitMs(randomInt(500, 1500));
      }
      break;
    case 'feed-scroll':
      await navigateTab('https://www.threads.com/');
      await waitMs(2000);
      await sendToContent({ action: 'humanScroll', times: randomInt(3, 8) });
      await waitMs(randomInt(2000, 5000));
      break;
    case 'like-followed':
      await navigateTab('https://www.threads.com/following/');
      await waitMs(2000);
      await sendToContent({ action: 'humanScroll', times: randomInt(1, 5) });
      await waitMs(1000);
      await sendToContent({ action: 'likeRandomPost' });
      await waitMs(randomInt(1000, 3000));
      break;
    case 'feed-reload':
      await navigateTab('https://www.threads.com/');
      await waitMs(2000);
      await sendToContent({ action: 'humanScroll', times: randomInt(2, 4) });
      await waitMs(randomInt(1000, 2000));
      await sendToContent({ action: 'clickLogo' });
      await waitMs(2000);
      await sendToContent({ action: 'humanScroll', times: randomInt(1, 3) });
      break;
    case 'visit-own-profile':
      if (state.ownUsername) {
        await navigateTab(`https://www.threads.com/@${state.ownUsername}`);
        await waitMs(2000);
        await sendToContent({ action: 'humanScroll', times: randomInt(2, 5) });
        await waitMs(randomInt(2000, 4000));
      }
      break;
    case 'check-activity':
      // Visit activity/notifications page, scroll, maybe click an entry
      await navigateTab('https://www.threads.com/activity');
      await waitMs(2000);
      await sendToContent({ action: 'humanScroll', times: randomInt(2, 5) });
      await waitMs(randomInt(2000, 4000));
      // Sometimes click a notification entry
      if (Math.random() < 0.4) {
        await sendToContent({ action: 'clickRandomPost' });
        await waitMs(randomInt(3000, 6000));
        await sendToContent({ action: 'humanScroll', times: randomInt(1, 3) });
      }
      break;
    case 'scroll-only':
      await sendToContent({ action: 'humanScroll', times: randomInt(2, 4) });
      await waitMs(randomInt(1000, 3000));
      break;
  }
}

// --- Stop ---

function stopCleaning() {
  state.phase = 'idle';
  chrome.alarms.clear(ALARM_NAME);
  addLog('info', 'Stopped.');
  saveState();
  chrome.runtime.sendMessage({ type: 'stopped' }).catch(() => {});
}

// --- Message Handling ---

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // From content script: follower batch — only accept during collection phase
  if (msg.type === 'followersBatch') {
    if (state.phase === 'collecting') {
      handleFollowerBatch(msg.followers);
    }
    return false;
  }

  if (msg.action === 'startCollecting') {
    startCollecting(msg.tabId).catch((err) => {
      addLog('info', `Collection error: ${err.message}`);
      state.phase = 'idle';
    });
    sendResponse({ ok: true });
    return true;
  }
  if (msg.action === 'stopCollecting') {
    stopCollecting();
    sendResponse({ ok: true });
    return false;
  }
  if (msg.action === 'startCleaning') {
    startCleaning(msg.config, msg.tabId).catch((err) => {
      addLog('info', `Fatal error: ${err.message}`);
      stopCleaning();
    });
    sendResponse({ ok: true });
    return true;
  }
  if (msg.action === 'resume') {
    resumeCleaning(msg.tabId).catch((err) => {
      addLog('info', `Resume error: ${err.message}`);
      stopCleaning();
    });
    sendResponse({ ok: true });
    return true;
  }
  if (msg.action === 'stop') {
    stopCleaning();
    sendResponse({ ok: true });
    return false;
  }
  if (msg.action === 'clearCollected') {
    state.collected = [];
    state.skippedFollowBack = 0;
    collectedSet.clear();
    seenFollowBack.clear();
    broadcastCollected();
    saveState();
    addLog('info', 'Collected list cleared.');
    sendResponse({ ok: true });
    return false;
  }
  if (msg.action === 'getState') {
    sendResponse({
      phase: state.phase,
      stats: { ...state.stats },
      log: state.log.slice(-30),
      config: state.config,
      collectedCount: state.collected.length,
      verifiedCount: state.verified.length,
      skippedFollowBack: state.skippedFollowBack,
      queueLength: state.queue.length,
      queueIndex: state.queueIndex,
    });
    return false;
  }
  sendResponse({ error: 'unknown action' });
  return false;
});

// --- Init ---

loadState().then(async () => {
  if (state.phase === 'waiting') {
    // Verify alarm still exists — if not, pause
    const alarm = await chrome.alarms.get(ALARM_NAME);
    if (!alarm) {
      addLog('info', 'Alarm lost after restart. Pausing.');
      state.phase = 'paused';
      saveState();
    }
    // else: alarm will handle resumption
  } else if (state.phase === 'collecting') {
    // was collecting when SW died — set idle, user must restart collection
    state.phase = 'idle';
    addLog('info', `Extension reloaded. ${state.collected.length} followers saved. Restart collection if needed.`);
    saveState();
  } else if (state.phase !== 'idle') {
    state.phase = 'paused';
    chrome.alarms.clear(ALARM_NAME);
    addLog('info', 'Extension reloaded. Press Resume to continue.');
    saveState();
  }
});
