// Threads Follower Cleaner - Content Script
// Executes page-level tasks on command from the background worker.
// Does NOT navigate — all navigation is handled by background.js.

(function () {
  'use strict';

  // --- DOM Helpers ---

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function randomInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  function findByText(selector, text, { container = document, exact = false } = {}) {
    const elements = container.querySelectorAll(selector);
    for (const el of elements) {
      const content = el.textContent.trim();
      if (exact ? content === text : content.includes(text)) return el;
    }
    return null;
  }

  function clickElement(el) {
    if (!el) return false;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.click();
    return true;
  }

  // --- Username extraction ---

  function extractUsername(href) {
    if (!href) return null;
    return href.replace(/^\/@/, '').split('/')[0] || null;
  }

  // --- Username detection ---

  function detectUsername() {
    const links = document.querySelectorAll('a[href^="/@"]');
    for (const link of links) {
      const text = link.textContent.trim();
      const label = link.getAttribute('aria-label') || '';
      if (text === 'Profil' || text === 'Profile' || label === 'Profil' || label === 'Profile') {
        return extractUsername(link.getAttribute('href'));
      }
    }
    const profileImg = document.querySelector('img[alt="Profil"], img[alt="Profile"]');
    if (profileImg) {
      const anchor = profileImg.closest('a');
      if (anchor) {
        const href = anchor.getAttribute('href');
        if (href && href.startsWith('/@')) return extractUsername(href);
      }
    }
    const urlMatch = window.location.pathname.match(/^\/@([A-Za-z0-9_.]+)/);
    if (urlMatch) return urlMatch[1];
    return null;
  }

  // --- Follower count reading ---

  async function readFollowerCount() {
    // Strategy: find a text node containing " Follower" or " followers",
    // then read the number from the sibling <span> with a title attribute.
    // This is structurally reliable and never matches dates.
    for (let attempt = 0; attempt < 5; attempt++) {
      const spans = document.querySelectorAll('span');
      for (const span of spans) {
        // Check if this span has a child text node " Follower" and a child <span> with the number
        const childNodes = Array.from(span.childNodes);
        const hasFollowerText = childNodes.some(
          n => n.nodeType === 3 && /^\s*[Ff]ollower[s]?\s*$/.test(n.textContent)
        );
        if (!hasFollowerText) continue;

        // Find the number span (child element with title attribute or numeric text)
        const numberSpan = span.querySelector('span[title]');
        if (numberSpan) {
          const raw = numberSpan.getAttribute('title') || numberSpan.textContent.trim();
          // Handle K/M suffixes: "1.2K" → 1200, "3M" → 3000000
          const kmMatch = raw.match(/^([\d]+(?:[.,]\d+)?)\s*([KkMm])$/);
          if (kmMatch) {
            const multiplier = kmMatch[2].match(/[Kk]/) ? 1000 : 1000000;
            const num = parseFloat(kmMatch[1].replace(',', '.'));
            if (!isNaN(num)) return Math.round(num * multiplier);
          }
          const cleaned = raw.replace(/[.,]/g, '');
          const num = parseInt(cleaned, 10);
          if (!isNaN(num)) return num;
        }

        // Fallback: parse the full textContent of this span
        const fullText = span.textContent.trim();
        const match = fullText.match(/^([\d]+(?:[.,]\d{3})*)\s*[Ff]ollower[s]?$/);
        if (match) {
          const num = parseInt(match[1].replace(/[.,]/g, ''), 10);
          if (!isNaN(num)) return num;
        }
        const kmMatch = fullText.match(/^([\d]+(?:[.,]\d+)?)\s*([KkMm])\s*[Ff]ollower[s]?$/);
        if (kmMatch) {
          const multiplier = kmMatch[2].match(/[Kk]/) ? 1000 : 1000000;
          const num = parseFloat(kmMatch[1].replace(',', '.'));
          if (!isNaN(num)) return Math.round(num * multiplier);
        }
      }
      if (attempt < 4) await sleep(1500);
    }
    return null;
  }

  // --- Watch follower modal (passive collection while user scrolls) ---

  let watcherActive = false;
  let watcherInterval = null;

  function startWatching(ownUsername) {
    if (watcherActive) return { ok: true, reason: 'already watching' };
    watcherActive = true;

    // Continuously scan the dialog for new usernames
    watcherInterval = setInterval(() => {
      const dialogs = document.querySelectorAll('[role="dialog"]');
      const dialog = dialogs.length > 0 ? dialogs[dialogs.length - 1] : null;
      if (!dialog) return; // no dialog open, keep waiting

      const links = dialog.querySelectorAll('a[href^="/@"]');
      const found = [];

      for (const link of links) {
        const href = link.getAttribute('href');
        if (!href || !href.startsWith('/@')) continue;
        const username = extractUsername(href);
        if (!username || username === ownUsername) continue;

        // Check follow-back status
        const status = getFollowStatus(link, dialog);

        found.push({ username, followedBack: status === 'following' });
      }

      if (found.length > 0) {
        try {
          chrome.runtime.sendMessage({
            type: 'followersBatch',
            followers: found,
          }).catch(() => stopWatching());
        } catch {
          // Extension context invalidated (reloaded) — stop watching
          stopWatching();
        }
      }
    }, 1000); // scan every second

    // Clean up on page unload (SPA navigation or full unload)
    window.addEventListener('pagehide', () => stopWatching());

    return { ok: true };
  }

  function stopWatching() {
    watcherActive = false;
    if (watcherInterval) {
      clearInterval(watcherInterval);
      watcherInterval = null;
    }
    return { ok: true };
  }

  // Determine if we follow a user back
  function getFollowStatus(linkElement, dialog) {
    let row = linkElement;
    for (let i = 0; i < 8; i++) {
      const parent = row.parentElement;
      if (!parent || parent === dialog) break;
      // Stop walking if this container has multiple profile links (crossed into another entry)
      if (parent.querySelectorAll('a[href^="/@"]').length > 1) break;
      const roleBtn = parent.querySelector('[role="button"]');
      if (roleBtn) {
        const text = roleBtn.textContent.trim();
        if (text === 'Gefolgt' || text === 'Following') return 'following';
        if (text === 'Auch folgen' || text === 'Follow' || text === 'Follow back') return 'not-following';
      }
      row = parent;
    }
    return 'not-following';
  }

  // --- Profile activity check ---

  async function checkProfileActivity() {
    const bodyText = document.body.innerText;

    // Check for private profile — also verify no post content exists (avoids false positives
    // from posts quoting this phrase)
    const hasPrivateText = bodyText.includes('Dieses Profil ist privat') || bodyText.includes('This profile is private');
    const hasPosts = document.querySelectorAll('a[href*="/post/"]').length > 0;
    const isPrivate = hasPrivateText && !hasPosts;
    if (isPrivate) {
      return { hasThreads: false, hasReplies: false, isPrivate: true };
    }

    // Check "Threads" tab for content
    const noThreads = bodyText.includes('Noch keine Threads') || bodyText.includes('No threads yet');

    if (!noThreads) {
      return { hasThreads: true, hasReplies: true, isPrivate: false };
    }

    // Threads tab is empty — check "Antworten"/"Replies" tab
    const repliesLink = Array.from(document.querySelectorAll('a')).find(a => {
      const t = a.textContent.trim();
      return t === 'Antworten' || t === 'Replies';
    });

    if (!repliesLink) {
      return { hasThreads: false, hasReplies: false, isPrivate: false };
    }

    clickElement(repliesLink);
    await sleep(2000);

    const repliesText = document.body.innerText;
    const noReplies = repliesText.includes('Noch keine Antworten') || repliesText.includes('No replies yet');

    // Navigate back to Threads tab
    const threadsLink = Array.from(document.querySelectorAll('a')).find(a => {
      const t = a.textContent.trim();
      return t === 'Threads';
    });
    if (threadsLink) clickElement(threadsLink);

    return { hasThreads: false, hasReplies: !noReplies, isPrivate: false };
  }

  // --- Follower removal ---

  async function removeFollower() {
    // Threads uses div[role="button"] not <button> — search both
    const allBtns = document.querySelectorAll('button, [role="button"]');
    let menuBtn = null;

    // First pass: find by text "Mehr" / "More" in header area
    for (const btn of allBtns) {
      const text = btn.textContent.trim();
      const ariaLabel = btn.getAttribute('aria-label') || '';
      if (text === 'Mehr' || text === 'More' || ariaLabel.includes('Mehr') || ariaLabel.includes('More')) {
        const rect = btn.getBoundingClientRect();
        // The profile ··· menu is in the header area (top < 300) and right-aligned
        if (rect.top > 100 && rect.top < 300 && rect.right > window.innerWidth * 0.4) {
          menuBtn = btn;
          break;
        }
      }
    }

    // Second pass: icon-only elements in the header area
    if (!menuBtn) {
      for (const btn of allBtns) {
        const rect = btn.getBoundingClientRect();
        if (rect.top < 100 || rect.top > 300 || rect.right < window.innerWidth * 0.5) continue;
        const text = btn.textContent.trim();
        if (['Auch folgen', 'Folgen', 'Gefolgt', 'Erwähnen', 'Profil bearbeiten', 'Posten',
             'Follow', 'Follow back', 'Following', 'Mention', 'Edit profile', 'Post',
             'Mehr', 'More'].includes(text)) continue;
        if (!text) { menuBtn = btn; break; }
      }
    }

    if (!menuBtn) return { success: false, error: 'menu-not-found' };

    clickElement(menuBtn);
    await sleep(1500);

    // Find "Follower entfernen" / "Remove follower" — it's a role="menuitem"
    await sleep(500);
    const menuItems = document.querySelectorAll('[role="menuitem"]');
    let removeItem = null;
    for (const item of menuItems) {
      const t = item.textContent.trim();
      if (t === 'Follower entfernen' || t === 'Remove follower') {
        removeItem = item;
        break;
      }
    }

    // Fallback: search in menu container
    if (!removeItem) {
      const menuCandidates = document.querySelectorAll('[role="menu"], [role="dialog"], [data-pressable-container]');
      const menuContainer = menuCandidates.length > 0 ? menuCandidates[menuCandidates.length - 1] : document;
      const found = findByText('div, span, button', 'Follower entfernen', { container: menuContainer }) ||
                    findByText('div, span, button', 'Remove follower', { container: menuContainer });
      if (found) {
        removeItem = found.closest('[role="menuitem"]') || found.closest('[role="button"]') || found;
      }
    }

    if (!removeItem) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(300);
      return { success: false, error: 'option-not-found' };
    }

    clickElement(removeItem);
    await sleep(3000); // wait for confirmation dialog to appear

    const allDialogs = document.querySelectorAll('[role="dialog"]');
    const confirmContainer = allDialogs.length > 0 ? allDialogs[allDialogs.length - 1] : document;
    const confirmBtn = findByText('button, [role="button"]', 'Entfernen', { container: confirmContainer, exact: true }) ||
                       findByText('button, [role="button"]', 'Remove', { container: confirmContainer, exact: true });
    if (!confirmBtn) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(300);
      return { success: false, error: 'confirm-not-found' };
    }

    clickElement(confirmBtn);
    await sleep(1000);
    return { success: true };
  }

  // --- Human actions ---

  async function humanScroll(times) {
    for (let i = 0; i < times; i++) {
      window.scrollBy({ top: randomInt(200, 600), behavior: 'smooth' });
      await sleep(randomInt(800, 2500));
    }
  }

  function clickLogo() {
    const logo = document.querySelector('a[href="/"] img[alt="Threads"]');
    if (logo) { clickElement(logo.closest('a') || logo); return true; }
    return false;
  }

  function clickRandomPost() {
    const postLinks = document.querySelectorAll('a[href*="/post/"]');
    if (postLinks.length > 0) {
      clickElement(postLinks[randomInt(0, postLinks.length - 1)]);
      return true;
    }
    return false;
  }

  async function likeRandomPost() {
    const likeButtons = [];
    const buttons = document.querySelectorAll('button');
    for (const btn of buttons) {
      const img = btn.querySelector('img[alt="Gefällt mir"], img[alt="Like"], img[alt="like"]');
      if (img) likeButtons.push(btn);
    }
    if (likeButtons.length > 0) {
      const target = likeButtons[randomInt(0, likeButtons.length - 1)];
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      await sleep(randomInt(500, 1500));
      clickElement(target);
      return true;
    }
    return false;
  }

  // --- Message Handler ---

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const handle = async () => {
      switch (msg.action) {
        case 'detectUsername':
          return { username: detectUsername() };
        case 'readFollowerCount':
          return { followerCount: await readFollowerCount() };
        case 'startWatching':
          return startWatching(msg.ownUsername);
        case 'stopWatching':
          return stopWatching();
        case 'checkProfileActivity':
          return await checkProfileActivity();
        case 'removeFollower':
          return await removeFollower();
        case 'humanScroll':
          await humanScroll(msg.times || 3);
          return { ok: true };
        case 'clickLogo':
          return { ok: clickLogo() };
        case 'clickRandomPost':
          return { ok: clickRandomPost() };
        case 'likeRandomPost':
          return { ok: await likeRandomPost() };
        default:
          return { error: 'unknown action' };
      }
    };
    handle()
      .then(sendResponse)
      .catch((err) => sendResponse({ error: err?.message || 'unknown' }));
    return true;
  });

  console.log('[Threads Follower Cleaner] Content script loaded on', window.location.href);
})();
