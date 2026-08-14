// X Score - Tweet Engagement Analyzer
// Based on X's official algorithm weights
// Sources: https://github.com/xai-org/x-algorithm, https://github.com/twitter/the-algorithm

(function() {
  'use strict';

  // Default weights published by X on 2026-08-13.
  // Source: xai-org/x-algorithm/home-mixer/params/param.rs
  // The scorer applies these values to Phoenix's predicted P(action).
  const WEIGHTS = {
    favorite: 0.5,
    reply: 5.0,
    retweet: 1.0,
    photoExpand: 0.05,
    videoOpen: 0.05,
    click: 0.4,
    openLink: 0.2,
    profileClick: 0.0,
    videoQualityView: 0.05,
    share: 2.0,
    shareViaDm: 5.0,
    shareViaCopyLink: 20.0,
    dwell: 0.0,
    quote: 5.0,
    quotedClick: 0.05,
    quotedVideoQualityView: 0.0,
    followAuthor: 4.0,
    postUnexplored: 0.02,
    continuousDwellTime: 0.004,
    continuousClickDwellTime: 0.0,
    notInterested: -43.2,
    blockAuthor: -31.2,
    muteAuthor: -58.8,
    report: -234.0,
    notDwelled: -0.02
  };

  const WEIGHTS_RELEASE_DATE = '2026-08-13';
  const DISPLAY_MODE_KEY = 'x-score-display-mode';
  const DISPLAY_MODES = {
    observed: 'observed',
    estimated: 'estimated'
  };

  const processedTweets = new WeakSet();
  let activeDisplayMode = null;

  function getDisplayMode() {
    if (activeDisplayMode) return activeDisplayMode;
    try {
      const savedMode = localStorage.getItem(DISPLAY_MODE_KEY);
      if (Object.values(DISPLAY_MODES).includes(savedMode)) {
        activeDisplayMode = savedMode;
        return activeDisplayMode;
      }
    } catch (_) {
      // Storage can be unavailable in restricted browsing contexts.
    }
    activeDisplayMode = DISPLAY_MODES.observed;
    return activeDisplayMode;
  }

  function setDisplayMode(mode) {
    if (!Object.values(DISPLAY_MODES).includes(mode)) return;
    activeDisplayMode = mode;
    try {
      localStorage.setItem(DISPLAY_MODE_KEY, mode);
    } catch (_) {
      // The selected mode still applies to the current popup if storage fails.
    }
  }

  function extractNumberFromLabel(label) {
    if (!label) return 0;
    const match = label.match(/([0-9][0-9,\.\s]*[KkMmGg億万千]?)/);
    if (!match) return 0;
    return parseEngagementNumber(match[1]);
  }

  function extractCountFromButton(buttonElement) {
    if (!buttonElement) return 0;
    const countElement = buttonElement.querySelector('[dir="ltr"]');
    if (countElement && countElement.textContent) {
      return parseEngagementNumber(countElement.textContent);
    }
    return extractNumberFromLabel(buttonElement.getAttribute('aria-label'));
  }

  function extractViewCount(tweetElement) {
    const analyticsLink = tweetElement.querySelector('a[href*="/analytics"]');
    if (analyticsLink) {
      const analyticsCount = extractNumberFromLabel(
        analyticsLink.textContent || analyticsLink.getAttribute('aria-label')
      );
      if (analyticsCount > 0) return analyticsCount;
      const analyticsInner = analyticsLink.querySelector('[dir="ltr"]');
      if (analyticsInner) {
        return extractNumberFromLabel(analyticsInner.textContent);
      }
    }

    const viewCountElement = tweetElement.querySelector('[data-testid="viewCount"]');
    if (viewCountElement) {
      const viewCount = extractNumberFromLabel(
        viewCountElement.textContent || viewCountElement.getAttribute('aria-label')
      );
      if (viewCount > 0) return viewCount;
      const viewInner = viewCountElement.querySelector('[dir="ltr"]');
      if (viewInner) return extractNumberFromLabel(viewInner.textContent);
    }

    const viewLabel = tweetElement.querySelector('[aria-label*="Views"], [aria-label*="表示回数"], [aria-label*="表示"]');
    if (viewLabel) {
      const labelCount = extractNumberFromLabel(
        viewLabel.getAttribute('aria-label') || viewLabel.textContent
      );
      if (labelCount > 0) return labelCount;
    }

    // Detail view: parse view count from action group aria-label
    let scope = tweetElement;
    for (let i = 0; i < 6 && scope; i++) {
      const actionGroup = scope.querySelector('[role="group"][aria-label*="件の表示"], [role="group"][aria-label*="Views"]');
      if (actionGroup) {
        const ariaLabel = actionGroup.getAttribute('aria-label') || '';
        const viewMatch = ariaLabel.match(/([0-9,\.]+)\s*(?:件の表示|Views)/);
        if (viewMatch) {
          return parseEngagementNumber(viewMatch[1]);
        }
      }
      scope = scope.parentElement;
    }

    // Detail view fallback: "件の表示" label with adjacent count
    const spans = tweetElement.querySelectorAll('span');
    for (const span of spans) {
      const text = (span.textContent || '').trim();
      if (text !== '件の表示' && text.toLowerCase() !== 'views') continue;

      let container = span.parentElement;
      for (let i = 0; i < 5 && container; i++) {
        const transitionEl = container.querySelector('[data-testid="app-text-transition-container"]');
        if (transitionEl) {
          const count = extractNumberFromLabel(transitionEl.textContent);
          if (count > 0) return count;
        }

        const prev = container.previousElementSibling;
        if (prev) {
          const prevTransition = prev?.querySelector?.('[data-testid="app-text-transition-container"]') || null;
          if (prevTransition) {
            const count = extractNumberFromLabel(prevTransition.textContent);
            if (count > 0) return count;
          }
          const prevCount = extractNumberFromLabel(prev.textContent);
          if (prevCount > 0) return prevCount;
        }

        container = container.parentElement;
      }
    }

    // Detail view fallback: transition container near "件の表示"
    const transitionContainers = tweetElement.querySelectorAll('[data-testid="app-text-transition-container"]');
    for (const container of transitionContainers) {
      const parentText = (container.parentElement?.textContent || '').trim();
      if (parentText.includes('件の表示') || parentText.toLowerCase().includes('views')) {
        const count = extractNumberFromLabel(container.textContent);
        if (count > 0) return count;
      }
    }

    return 0;
  }

  function getTweetId(tweetElement) {
    const statusLink = tweetElement.querySelector('a[href*="/status/"]');
    const href = statusLink?.getAttribute('href') || '';
    const match = href.match(/\/status\/(\d+)/);
    return match ? match[1] : '';
  }

  // Parse engagement numbers (e.g., "1.2K" -> 1200)
  function parseEngagementNumber(text) {
    if (text === null || text === undefined) return 0;
    // Remove commas, control characters, and invisible characters
    const normalized = String(text).trim()
      .replace(/,/g, '')
      .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g, '');

    let value = 0;
    let handled = false;

    const japaneseUnits = [
      ['億', 100000000],
      ['万', 10000],
      ['千', 1000]
    ];

    for (const [unit, multiplier] of japaneseUnits) {
      if (normalized.includes(unit)) {
        value = parseFloat(normalized.replace(new RegExp(unit, 'g'), '')) * multiplier;
        handled = true;
        break;
      }
    }

    if (!handled) {
      // Latin units (K/k, M/m, G/g)
      const unitMatch = normalized.match(/^([0-9]+\.?[0-9]*)([KkMmGg])$/);
      if (unitMatch) {
        const val = parseFloat(unitMatch[1]);
        const unit = unitMatch[2].toLowerCase();
        if (Number.isFinite(val)) {
          if (unit === 'k') value = val * 1000;
          if (unit === 'm') value = val * 1000000;
          if (unit === 'g') value = val * 1000000000;
          handled = true;
        }
      }
    }

    if (!handled) {
      const numeric = parseFloat(normalized);
      value = Number.isFinite(numeric) ? numeric : 0;
    }

    return Math.round(value);
  }

  // Extract tweet data from DOM
  function extractTweetData(tweetElement) {
    const data = {
      text: '',
      likes: 0,
      replies: 0,
      reposts: 0,
      views: 0,
      bookmarks: 0,
      hasMedia: false,
      hasVideo: false,
      hasLink: false,
      isThread: false
    };

    // Get tweet text
    const textElement = tweetElement.querySelector('[data-testid="tweetText"]');
    if (textElement) {
      data.text = textElement.textContent || '';
    }

    // Get engagement metrics
    const replyButton = tweetElement.querySelector('[data-testid="reply"]');
    const retweetButton = tweetElement.querySelector('[data-testid="retweet"], [data-testid="unretweet"], [data-testid="repost"]');
    const likeButton = tweetElement.querySelector('[data-testid="like"], [data-testid="unlike"]');
    const bookmarkButton = tweetElement.querySelector('[data-testid="bookmark"]');

    data.replies = extractCountFromButton(replyButton);
    data.reposts = extractCountFromButton(retweetButton);
    data.likes = extractCountFromButton(likeButton);
    data.bookmarks = extractCountFromButton(bookmarkButton);
    data.views = extractViewCount(tweetElement);

    // Check for media
    data.hasMedia = !!tweetElement.querySelector('[data-testid="tweetPhoto"]');
    data.hasVideo = !!tweetElement.querySelector('[data-testid="videoPlayer"]') ||
                    !!tweetElement.querySelector('[data-testid="videoComponent"]');
    data.hasLink = !!tweetElement.querySelector('[data-testid="card.wrapper"]');

    return data;
  }

  // Analyze text features
  function analyzeText(text) {
    return {
      length: text.length,
      wordCount: text.split(/\s+/).filter(w => w.length > 0).length,
      hashtags: (text.match(/#[\w\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]+/g) || []).length,
      mentions: (text.match(/@\w+/g) || []).length,
      urls: (text.match(/https?:\/\/\S+/g) || []).length,
      emojis: (text.match(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu) || []).length,
      hasQuestion: text.includes('?') || text.includes('？'),
      lineBreaks: (text.match(/\n/g) || []).length
    };
  }

  function clampProbability(value) {
    return Math.max(0, Math.min(Number.isFinite(value) ? value : 0, 1));
  }

  // Estimate Phoenix action probabilities from public post data. X's per-viewer
  // model outputs are private, so this is an explanatory estimate, not the
  // score used by X for any particular viewer.
  function calculateScore(tweetData) {
    const textFeatures = analyzeText(tweetData.text);

    // Calculate engagement rate
    let engagementRate = 0;
    if (tweetData.views > 0) {
      engagementRate = (tweetData.likes + tweetData.replies + tweetData.reposts) / tweetData.views;
    }

    const hasObservedViews = tweetData.views > 0;
    const baseline = hasObservedViews ? tweetData.views : 1000;
    const favorite = clampProbability(tweetData.likes / baseline);
    const reply = clampProbability(tweetData.replies / baseline);
    const retweet = clampProbability(tweetData.reposts / baseline);
    const visibleEngagement = favorite + reply + retweet;
    const estimatedClick = clampProbability(visibleEngagement * 2.2);

    const publicRateSource = hasObservedViews ? DISPLAY_MODES.observed : DISPLAY_MODES.estimated;
    const signals = {
      favorite: { probability: favorite, source: publicRateSource },
      reply: { probability: reply, source: publicRateSource },
      retweet: { probability: retweet, source: publicRateSource },
      click: { probability: estimatedClick, source: 'estimated' },
      photoExpand: {
        probability: tweetData.hasMedia ? clampProbability(estimatedClick * 0.35) : 0,
        source: 'estimated'
      },
      videoOpen: {
        probability: tweetData.hasVideo ? clampProbability(estimatedClick * 0.6) : 0,
        source: 'estimated'
      },
      videoQualityView: {
        probability: tweetData.hasVideo ? clampProbability(estimatedClick * 0.35) : 0,
        source: 'estimated'
      },
      openLink: {
        probability: tweetData.hasLink ? clampProbability(estimatedClick * 0.3) : 0,
        source: 'estimated'
      },
      share: { probability: clampProbability(retweet * 0.2), source: 'estimated' },
      shareViaDm: { probability: clampProbability(retweet * 0.04), source: 'estimated' },
      shareViaCopyLink: { probability: clampProbability(retweet * 0.08), source: 'estimated' },
      quote: { probability: clampProbability(retweet * 0.1), source: 'estimated' },
      followAuthor: { probability: clampProbability(favorite * 0.02), source: 'estimated' }
    };

    const breakdown = Object.fromEntries(
      Object.entries(signals).map(([action, signal]) => [action, {
        ...signal,
        weight: WEIGHTS[action],
        contribution: signal.probability * WEIGHTS[action]
      }])
    );
    const totalWithEstimates = Object.values(breakdown)
      .reduce((total, signal) => total + signal.contribution, 0);
    const observedTotal = hasObservedViews
      ? Object.values(breakdown)
        .filter(signal => signal.source === DISPLAY_MODES.observed)
        .reduce((total, signal) => total + signal.contribution, 0)
      : null;

    return {
      observedTotal,
      totalWithEstimates,
      breakdown: breakdown,
      engagement: {
        likes: tweetData.likes,
        replies: tweetData.replies,
        reposts: tweetData.reposts,
        views: tweetData.views,
        bookmarks: tweetData.bookmarks,
        rate: engagementRate
      },
      textFeatures: textFeatures,
      hasMedia: tweetData.hasMedia,
      hasVideo: tweetData.hasVideo,
      hasObservedViews,
      weightsReleaseDate: WEIGHTS_RELEASE_DATE
    };
  }

  // Get score color class
  function getScoreClass(score) {
    if (score >= 0.25) return 'score-very-high';
    if (score >= 0.1) return 'score-high';
    if (score >= 0.025) return 'score-medium';
    return 'score-low';
  }

  function getScoreForMode(scoreData, mode) {
    return mode === DISPLAY_MODES.estimated
      ? scoreData.totalWithEstimates
      : scoreData.observedTotal;
  }

  function updateBadgeForMode(badge, mode) {
    const rawScore = mode === DISPLAY_MODES.estimated
      ? badge.dataset.xScoreEstimated
      : badge.dataset.xScoreObserved;
    const score = rawScore === '' ? null : Number(rawScore);
    badge.className = `x-score-badge ${score === null ? 'score-unavailable' : getScoreClass(score)}`;
    badge.querySelector('.x-score-badge-value').textContent = score === null ? '—' : score.toFixed(3);
    const labelKey = mode === DISPLAY_MODES.estimated ? 'estimatedScore' : 'observedScore';
    const accessibleScore = score === null ? chrome.i18n.getMessage('scoreUnavailable') : score.toFixed(3);
    badge.setAttribute('aria-label', `${chrome.i18n.getMessage(labelKey)}: ${accessibleScore}`);
  }

  function updateAllBadgesForMode(mode) {
    document.querySelectorAll('.x-score-badge').forEach(badge => updateBadgeForMode(badge, mode));
  }

  // Create score badge
  function createScoreBadge(scoreData) {
    const mode = getDisplayMode();
    const badge = document.createElement('button');
    badge.type = 'button';
    badge.className = 'x-score-badge';
    badge.setAttribute('aria-haspopup', 'dialog');
    badge.setAttribute('aria-expanded', 'false');
    badge.dataset.xScoreObserved = scoreData.observedTotal === null ? '' : String(scoreData.observedTotal);
    badge.dataset.xScoreEstimated = String(scoreData.totalWithEstimates);
    badge.innerHTML = `
      <span class="x-score-badge-icon" aria-hidden="true">X</span>
      <span class="x-score-badge-value"></span>
    `;
    updateBadgeForMode(badge, mode);

    badge.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      showScorePopup(badge, scoreData);
    });

    return badge;
  }

  // Show detailed popup
  function showScorePopup(badge, scoreData) {
    // Remove existing popup
    const existingPopup = document.querySelector('.x-score-popup');
    if (existingPopup) {
      if (existingPopup.matches(':popover-open')) {
        existingPopup.hidePopover();
      } else {
        existingPopup.remove();
      }
    }

    const popup = document.createElement('div');
    popup.className = 'x-score-popup';
    popup.popover = 'auto';
    popup.setAttribute('role', 'dialog');
    popup.setAttribute('aria-labelledby', 'x-score-popup-title');
    const mode = getDisplayMode();
    const displayedScore = getScoreForMode(scoreData, mode);
    const includesEstimates = mode === DISPLAY_MODES.estimated;

    const engRate = scoreData.engagement.rate > 0
      ? (scoreData.engagement.rate * 100).toFixed(3) + '%'
      : 'N/A';

    const scoreLabel = displayedScore === null
      ? chrome.i18n.getMessage('scoreUnavailable')
      : displayedScore >= 0.25
        ? chrome.i18n.getMessage('scoreVeryHigh')
        : displayedScore >= 0.1
          ? chrome.i18n.getMessage('scoreHigh')
          : displayedScore >= 0.025
            ? chrome.i18n.getMessage('scoreMedium')
            : chrome.i18n.getMessage('scoreLow');

    const sortedBreakdown = Object.entries(scoreData.breakdown)
      .filter(([_, data]) => includesEstimates || data.source === DISPLAY_MODES.observed)
      .filter(([_, data]) => data.contribution > 0)
      .sort((a, b) => b[1].contribution - a[1].contribution);
    const maxContribution = Math.max(...sortedBreakdown.map(([_, data]) => data.contribution), 0.000001);

    const actionLabels = {
      favorite: chrome.i18n.getMessage('favorite'),
      reply: chrome.i18n.getMessage('reply'),
      retweet: chrome.i18n.getMessage('repost'),
      click: chrome.i18n.getMessage('postClick'),
      photoExpand: chrome.i18n.getMessage('photoExpand'),
      videoOpen: chrome.i18n.getMessage('videoOpen'),
      videoQualityView: chrome.i18n.getMessage('videoQualityView'),
      openLink: chrome.i18n.getMessage('openLink'),
      share: chrome.i18n.getMessage('share'),
      shareViaDm: chrome.i18n.getMessage('shareViaDm'),
      shareViaCopyLink: chrome.i18n.getMessage('shareViaCopyLink'),
      quote: chrome.i18n.getMessage('quote'),
      followAuthor: chrome.i18n.getMessage('followAuthor')
    };

    const breakdownHtml = sortedBreakdown.length > 0 ? sortedBreakdown.map(([action, data]) => `
      <div class="x-score-breakdown-item">
        <div class="x-score-breakdown-heading">
          <span class="x-score-breakdown-label">${actionLabels[action] || action}</span>
          <span class="x-score-signal-source ${data.source}">${chrome.i18n.getMessage(data.source)}</span>
        </div>
        <div class="x-score-breakdown-meta">
          <span>P ${(data.probability * 100).toFixed(3)}%</span>
          <span>×${data.weight}</span>
          <strong>+${data.contribution.toFixed(4)}</strong>
        </div>
        <div class="x-score-breakdown-bar-container">
          <div class="x-score-breakdown-bar" style="width: ${Math.max(2, data.contribution / maxContribution * 100)}%"></div>
        </div>
      </div>
    `).join('') : `
      <div class="x-score-empty-state">
        <strong>${chrome.i18n.getMessage('noContributions')}</strong>
        <span>${chrome.i18n.getMessage('noContributionsAction')}</span>
      </div>
    `;

    const mediaType = scoreData.hasVideo
      ? chrome.i18n.getMessage('mediaVideo')
      : scoreData.hasMedia
        ? chrome.i18n.getMessage('mediaImage')
        : chrome.i18n.getMessage('mediaNone');

    popup.innerHTML = `
      <div class="x-score-popup-header">
        <div>
          <div class="x-score-popup-eyebrow">${chrome.i18n.getMessage('weightsUpdated', [scoreData.weightsReleaseDate])}</div>
          <h2 class="x-score-popup-title" id="x-score-popup-title">${chrome.i18n.getMessage(includesEstimates ? 'estimatedScore' : 'observedScore')}</h2>
        </div>
        <button type="button" class="x-score-popup-close" aria-label="${chrome.i18n.getMessage('close')}">
          <span aria-hidden="true">×</span>
        </button>
      </div>

      <div class="x-score-mode-switch" role="group" aria-label="${chrome.i18n.getMessage('displayMode')}">
        <button type="button" data-x-score-mode="observed" aria-pressed="${String(!includesEstimates)}">
          ${chrome.i18n.getMessage('observedOnly')}
        </button>
        <button type="button" data-x-score-mode="estimated" aria-pressed="${String(includesEstimates)}">
          ${chrome.i18n.getMessage('includeEstimates')}
        </button>
      </div>

      <div class="x-score-summary">
        <div>
          <div class="x-score-popup-score ${displayedScore === null ? 'score-unavailable' : getScoreClass(displayedScore)}">${displayedScore === null ? '—' : displayedScore.toFixed(3)}</div>
          <div class="x-score-score-label">${scoreLabel}</div>
        </div>
        <p class="x-score-summary-note">${chrome.i18n.getMessage(includesEstimates ? 'scoreCaveat' : 'observedScoreCaveat')}</p>
      </div>

      <div class="x-score-data-quality ${scoreData.hasObservedViews ? 'has-views' : 'no-views'}">
        <span class="x-score-data-quality-dot" aria-hidden="true"></span>
        <span>${chrome.i18n.getMessage(scoreData.hasObservedViews ? 'usingObservedViews' : includesEstimates ? 'usingFallbackViews' : 'observedViewsRequired')}</span>
      </div>

      <div class="x-score-popup-section">
        <h3 class="x-score-popup-section-title">${chrome.i18n.getMessage('engagementMetrics')}</h3>
        <div class="x-score-popup-grid">
          <div class="x-score-popup-item">
            <span class="x-score-popup-label">${chrome.i18n.getMessage('likes')}</span>
            <span class="x-score-popup-value">${formatNumber(scoreData.engagement.likes)}</span>
          </div>
          <div class="x-score-popup-item">
            <span class="x-score-popup-label">${chrome.i18n.getMessage('replies')}</span>
            <span class="x-score-popup-value">${formatNumber(scoreData.engagement.replies)}</span>
          </div>
          <div class="x-score-popup-item">
            <span class="x-score-popup-label">${chrome.i18n.getMessage('reposts')}</span>
            <span class="x-score-popup-value">${formatNumber(scoreData.engagement.reposts)}</span>
          </div>
          <div class="x-score-popup-item">
            <span class="x-score-popup-label">${chrome.i18n.getMessage('views')}</span>
            <span class="x-score-popup-value">${formatNumber(scoreData.engagement.views)}</span>
          </div>
          <div class="x-score-popup-item">
            <span class="x-score-popup-label">${chrome.i18n.getMessage('bookmarks')}</span>
            <span class="x-score-popup-value">${formatNumber(scoreData.engagement.bookmarks)}</span>
          </div>
          <div class="x-score-popup-item">
            <span class="x-score-popup-label">${chrome.i18n.getMessage('engagementRate')}</span>
            <span class="x-score-popup-value">${engRate}</span>
          </div>
        </div>
      </div>

      <div class="x-score-popup-section">
        <div class="x-score-section-heading">
          <h3 class="x-score-popup-section-title">${chrome.i18n.getMessage('scoreBreakdown')}</h3>
          <span class="x-score-section-hint">${chrome.i18n.getMessage('largestFirst')}</span>
        </div>
        <div class="x-score-breakdown-list">
          ${breakdownHtml}
        </div>
        <div class="x-score-formula">
          <span>Score = Σ (weight × P(action))</span>
          <span>${chrome.i18n.getMessage(includesEstimates ? 'estimatedSignalsNote' : 'observedSignalsNote')}</span>
        </div>
      </div>

      <div class="x-score-popup-section">
        <h3 class="x-score-popup-section-title">${chrome.i18n.getMessage('content')}</h3>
        <div class="x-score-popup-grid">
          <div class="x-score-popup-item">
            <span class="x-score-popup-label">${chrome.i18n.getMessage('characterCount')}</span>
            <span class="x-score-popup-value">${scoreData.textFeatures.length}</span>
          </div>
          <div class="x-score-popup-item">
            <span class="x-score-popup-label">${chrome.i18n.getMessage('hashtags')}</span>
            <span class="x-score-popup-value">${scoreData.textFeatures.hashtags}</span>
          </div>
          <div class="x-score-popup-item">
            <span class="x-score-popup-label">${chrome.i18n.getMessage('mentions')}</span>
            <span class="x-score-popup-value">${scoreData.textFeatures.mentions}</span>
          </div>
          <div class="x-score-popup-item">
            <span class="x-score-popup-label">${chrome.i18n.getMessage('media')}</span>
            <span class="x-score-popup-value">${mediaType}</span>
          </div>
        </div>
      </div>

      <div class="x-score-popup-section">
        <h3 class="x-score-popup-section-title">${chrome.i18n.getMessage('negativeSignals')}</h3>
        <div class="x-score-weight-chips">
          <span>${chrome.i18n.getMessage('notInterested')} <strong>−43.2</strong></span>
          <span>${chrome.i18n.getMessage('blockAuthor')} <strong>−31.2</strong></span>
          <span>${chrome.i18n.getMessage('muteAuthor')} <strong>−58.8</strong></span>
          <span>${chrome.i18n.getMessage('report')} <strong>−234</strong></span>
          <span>${chrome.i18n.getMessage('notDwelled')} <strong>−0.02</strong></span>
        </div>
        <p class="x-score-section-note">${chrome.i18n.getMessage('negativeSignalsNote')}</p>
      </div>

      <div class="x-score-popup-footer">
        <a href="https://github.com/xai-org/x-algorithm/blob/main/home-mixer/params/param.rs" target="_blank" rel="noopener noreferrer">
          ${chrome.i18n.getMessage('footer')}
        </a>
      </div>
    `;

    popup.querySelector('.x-score-popup-close').addEventListener('click', () => popup.hidePopover());
    popup.querySelectorAll('[data-x-score-mode]').forEach(modeButton => {
      modeButton.addEventListener('click', () => {
        const nextMode = modeButton.dataset.xScoreMode;
        if (nextMode === mode) return;
        setDisplayMode(nextMode);
        updateAllBadgesForMode(nextMode);
        showScorePopup(badge, scoreData);
      });
    });
    popup.addEventListener('toggle', (toggleEvent) => {
      const isOpen = toggleEvent.newState === 'open';
      badge.setAttribute('aria-expanded', String(isOpen));
      if (!isOpen) {
        window.removeEventListener('scroll', closeOnScroll);
        popup.remove();
      }
    });

    document.body.appendChild(popup);
    popup.showPopover();

    // Position popup next to the trigger while keeping it inside the viewport.
    const rect = badge.getBoundingClientRect();
    const popupRect = popup.getBoundingClientRect();
    const viewportPadding = 12;
    const fitsBelow = rect.bottom + 8 + popupRect.height <= window.innerHeight - viewportPadding;
    const top = fitsBelow
      ? rect.bottom + 8
      : Math.max(viewportPadding, rect.top - popupRect.height - 8);
    const left = Math.min(
      Math.max(viewportPadding, rect.left),
      window.innerWidth - popupRect.width - viewportPadding
    );
    popup.style.top = `${top}px`;
    popup.style.left = `${left}px`;

    const closeOnScroll = () => {
      if (popup.matches(':popover-open')) popup.hidePopover();
    };
    window.addEventListener('scroll', closeOnScroll, { passive: true, once: true });
  }

  // Format large numbers
  function formatNumber(num) {
    if (num >= 1000000) {
      return (num / 1000000).toFixed(1) + 'M';
    }
    if (num >= 1000) {
      return (num / 1000).toFixed(1) + 'K';
    }
    return num.toString();
  }

  // Process a single tweet
  function processTweet(tweetElement) {
    const tweetId = getTweetId(tweetElement);
    const previousId = tweetElement.dataset.xScoreId || '';

    // Handle recycled elements: clear old badge if ID changed or became unknown
    if (previousId && (tweetId === '' || previousId !== tweetId)) {
      const existingBadge = tweetElement.querySelector('.x-score-badge');
      if (existingBadge) {
        existingBadge.remove();
      }
      processedTweets.delete(tweetElement);
    }

    if (processedTweets.has(tweetElement)) return;
    processedTweets.add(tweetElement);
    
    // Always update ID to match current element content (including empty id)
    tweetElement.dataset.xScoreId = tweetId;

    const tweetData = extractTweetData(tweetElement);

    // Skip tweets with no content
    if (!tweetData.text && !tweetData.hasMedia && !tweetData.hasVideo) return;

    const scoreData = calculateScore(tweetData);
    const badge = createScoreBadge(scoreData);

    // Find a good place to insert the badge
    const actionBar = tweetElement.querySelector('[role="group"]');
    if (actionBar) {
      actionBar.style.position = 'relative';
      badge.style.marginLeft = '12px';
      actionBar.appendChild(badge);
    }
  }

  // Find and process all tweets
  function processAllTweets() {
    const tweets = document.querySelectorAll('[data-testid="tweet"]');
    tweets.forEach(processTweet);
  }

  // Initialize
  function init() {
    // Process existing tweets
    processAllTweets();

    // Observe for new tweets
    const observer = new MutationObserver((mutations) => {
      let shouldProcess = false;
      for (const mutation of mutations) {
        if (mutation.addedNodes.length > 0) {
          shouldProcess = true;
          break;
        }
      }
      if (shouldProcess) {
        requestAnimationFrame(processAllTweets);
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });

    // Also process on scroll (for virtual scrolling)
    let scrollTimeout;
    window.addEventListener('scroll', () => {
      clearTimeout(scrollTimeout);
      scrollTimeout = setTimeout(processAllTweets, 200);
    }, { passive: true });
  }

  // Start when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
