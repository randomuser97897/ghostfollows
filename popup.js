const $ = (sel) => document.querySelector(sel);

let activeTabId = null;
let currentPhase = 'idle'; // idle | collecting | processing | paused | waiting

// --- Init ---

chrome.tabs.query({ url: 'https://www.threads.com/*' }, (tabs) => {
  if (tabs.length > 0) {
    activeTabId = tabs[0].id;
  }
  chrome.runtime.sendMessage({ action: 'getState' }, (response) => {
    if (response) {
      currentPhase = response.phase || 'idle';
      if (response.config) {
        $('#minFollowers').value = response.config.minFollowers ?? 10;
        $('#batchSize').value = response.config.batchSize ?? 1;
        $('#removeInactive').checked = response.config.removeInactive !== false;
        $('#removePrivate').checked = response.config.removePrivate !== false;
      }
      if (response.stats) updateStats(response.stats);
      if (response.log) renderLog(response.log);
      updateCollectedCount(response.collectedCount || 0, response.skippedFollowBack || 0, response.verifiedCount || 0);
      if (response.queueLength > 0) {
        $('#queueInfo').textContent = `${response.queueIndex} / ${response.queueLength}`;
        $('#queueRow').style.display = 'flex';
      }
    }
    updateUI();
  });
});

// --- UI ---

function updateUI() {
  const collectBtn = $('#collectBtn');
  const cleanBtn = $('#cleanBtn');
  const clearBtn = $('#clearBtn');
  const collectInd = $('#collectIndicator');
  const cleanInd = $('#cleanIndicator');

  if (!activeTabId) {
    collectBtn.disabled = true;
    collectBtn.textContent = 'Waiting for Threads tab...';
    cleanBtn.disabled = true;
    return;
  }

  // Collect button
  if (currentPhase === 'collecting') {
    collectBtn.textContent = 'Stop Collecting';
    collectBtn.className = 'btn btn-red';
    collectBtn.disabled = false;
    collectInd.className = 'phase-indicator phase-collecting';
    cleanBtn.disabled = true;
    clearBtn.disabled = true;
  } else if (currentPhase === 'idle') {
    collectBtn.textContent = 'Start Collecting';
    collectBtn.className = 'btn btn-blue';
    collectBtn.disabled = false;
    collectInd.className = 'phase-indicator phase-idle';
    cleanBtn.disabled = false;
    clearBtn.disabled = false;
  } else if (currentPhase === 'paused') {
    collectBtn.disabled = true;
    collectInd.className = 'phase-indicator phase-idle';
    cleanBtn.textContent = 'Resume Cleaning';
    cleanBtn.className = 'btn btn-green';
    cleanBtn.disabled = false;
    cleanInd.className = 'phase-indicator phase-paused';
    clearBtn.disabled = true;
  } else {
    // processing / waiting
    collectBtn.disabled = true;
    collectInd.className = 'phase-indicator phase-idle';
    cleanBtn.textContent = 'Stop Cleaning';
    cleanBtn.className = 'btn btn-red';
    cleanBtn.disabled = false;
    cleanInd.className = 'phase-indicator phase-cleaning';
    clearBtn.disabled = true;
    $('#status').classList.add('visible');
  }
}

function updateCollectedCount(count, skipped, verified) {
  $('#collectedCount').textContent = count;
  if (skipped > 0) {
    $('#skippedInfo').textContent = `(${skipped} followed back — skipped)`;
  }
  if (verified > 0) {
    $('#verifiedInfo').textContent = `(${verified} verified — won't be re-checked)`;
  }
}

function updateStats(stats) {
  $('#scannedCount').textContent = stats.scanned ?? 0;
  $('#removedCount').textContent = stats.removed ?? 0;
  $('#skippedCount').textContent = stats.skipped ?? 0;
  $('#status').classList.add('visible');
}

function renderLog(entries) {
  const logEl = $('#log');
  while (logEl.firstChild) logEl.removeChild(logEl.firstChild);
  const recent = entries.slice(-30);
  for (const entry of recent) {
    const div = document.createElement('div');
    div.className = `log-${entry.type}`;
    div.textContent = entry.text;
    logEl.appendChild(div);
  }
  logEl.scrollTop = logEl.scrollHeight;
}

function getConfig() {
  return {
    minFollowers: parseInt($('#minFollowers').value) || 10,
    batchSize: Math.min(5, Math.max(1, parseInt($('#batchSize').value) || 1)),
    removeInactive: $('#removeInactive').checked,
    removePrivate: $('#removePrivate').checked,
  };
}

// --- Event Listeners ---

$('#collectBtn').addEventListener('click', () => {
  if (!activeTabId) return;
  if (currentPhase === 'collecting') {
    chrome.runtime.sendMessage({ action: 'stopCollecting' });
    currentPhase = 'idle';
  } else {
    chrome.runtime.sendMessage({ action: 'startCollecting', tabId: activeTabId });
    currentPhase = 'collecting';
  }
  updateUI();
});

$('#cleanBtn').addEventListener('click', () => {
  if (!activeTabId) return;
  if (currentPhase === 'paused') {
    chrome.runtime.sendMessage({ action: 'resume', tabId: activeTabId });
    currentPhase = 'processing';
  } else if (currentPhase === 'processing' || currentPhase === 'waiting') {
    chrome.runtime.sendMessage({ action: 'stop' });
    currentPhase = 'idle';
  } else {
    const config = getConfig();
    chrome.runtime.sendMessage({ action: 'startCleaning', config, tabId: activeTabId });
    currentPhase = 'processing';
    $('#status').classList.add('visible');
  }
  updateUI();
});

$('#clearBtn').addEventListener('click', () => {
  if (currentPhase !== 'idle') return;
  chrome.runtime.sendMessage({ action: 'clearCollected' });
  updateCollectedCount(0, 0, 0);
});

// --- Listen for updates ---

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'stats') updateStats(msg.stats);
  if (msg.type === 'collected') updateCollectedCount(msg.count, msg.skipped, msg.verified);
  if (msg.type === 'log') {
    const logEl = $('#log');
    const div = document.createElement('div');
    div.className = `log-${msg.entry.type}`;
    div.textContent = msg.entry.text;
    logEl.appendChild(div);
    logEl.scrollTop = logEl.scrollHeight;
    while (logEl.childNodes.length > 30) logEl.removeChild(logEl.firstChild);
  }
  if (msg.type === 'stopped') {
    currentPhase = 'idle';
    updateUI();
  }
  if (msg.type === 'phaseChanged') {
    currentPhase = msg.phase;
    updateUI();
  }
});
