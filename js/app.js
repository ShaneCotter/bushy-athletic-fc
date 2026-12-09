import { CONFIG } from './config.js';
import {
  mergeCompletedSeasons,
  mergeCurrentSeason,
  rankPlayers,
  sortPlayers,
} from './aggregate.js';
import { playerDisplayName } from './display-names.js';

/** @typedef {import('./types.js').DashboardStats} DashboardStats */
/** @typedef {import('./types.js').SeasonBundle} SeasonBundle */
/** @typedef {import('./types.js').MatchSummary} MatchSummary */

const CACHE_KEY = 'ucfl-dashboard-stats-v18';
const THEME_STORAGE_KEY = 'bushy-theme';
const CURRENT_SEASON_URL = 'data/current-season.json';
const COMPLETED_SEASONS_URL = 'data/completed-seasons.json';
const RESULTS_PAGE_SIZE = 10;
const LEADERBOARD_PREVIEW_LIMIT = 10;

const SECTION_TARGETS = {
  home: 'home',
  fixtures: 'fixtures',
  stats: 'season',
  results: 'results',
};

const NAV_SECTIONS = ['home', 'fixtures', 'stats', 'results'];

/** @type {DashboardStats|null} */
let currentStats = null;
/** @type {string} */
let activeSeasonId = CONFIG.defaultSeasonId;
/** @type {'home'|'fixtures'|'stats'|'results'} */
let activeSection = 'home';
/** @type {'goals'|'appearances'|'minutes'|'yellowCards'|'redCards'} */
let activeMetric = 'goals';
let resultsPage = 0;
let playerSearchQuery = '';
let resultsSearchQuery = '';
let leaderboardExpanded = false;
let scrollSpyInitialized = false;
let scrollSpyTicking = false;

const elements = {
  loading: document.getElementById('loading'),
  loadingText: document.getElementById('loading-text'),
  error: document.getElementById('error'),
  errorText: document.getElementById('error-text'),
  retryBtn: document.getElementById('retry-btn'),
  dashboard: document.getElementById('dashboard'),
  matchdayHub: document.getElementById('matchday-hub'),
  seasonSelect: document.getElementById('season-select'),
  playerSearch: document.getElementById('player-search'),
  resultsSearch: document.getElementById('results-search'),
  moreFixturesWrap: document.getElementById('more-fixtures-wrap'),
  fixturesList: document.getElementById('fixtures-list'),
  resultsPanel: document.getElementById('results-panel'),
  resultsPagination: document.getElementById('results-pagination'),
  summaryCards: document.getElementById('summary-cards'),
  leagueTableSection: document.getElementById('league-table-section'),
  leagueTablePanel: document.getElementById('league-table-panel'),
  leaderboardTabs: document.getElementById('leaderboard-tabs'),
  leaderboardPanel: document.getElementById('leaderboard-panel'),
  leaderboardToggleWrap: document.getElementById('leaderboard-toggle-wrap'),
  navButtons: document.querySelectorAll('[data-nav]'),
  themeToggle: document.getElementById('theme-toggle'),
};

init();

function initTheme() {
  let saved = null;
  try {
    saved = localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    // Ignore storage access errors.
  }

  applyTheme(saved === 'light' ? 'light' : 'dark', false);

  elements.themeToggle?.addEventListener('click', () => {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    applyTheme(isLight ? 'dark' : 'light', true);
  });
}

/** @param {'dark'|'light'} theme @param {boolean} persist */
function applyTheme(theme, persist) {
  if (theme === 'light') {
    document.documentElement.setAttribute('data-theme', 'light');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }

  const themeColorMeta = document.querySelector('meta[name="theme-color"]');
  if (themeColorMeta) {
    themeColorMeta.setAttribute('content', theme === 'light' ? '#ffffff' : '#021f59');
  }

  if (elements.themeToggle) {
    const isLight = theme === 'light';
    const label = isLight ? 'Switch to dark mode' : 'Switch to light mode';
    elements.themeToggle.setAttribute('aria-label', label);
    elements.themeToggle.setAttribute('title', label);
    elements.themeToggle.setAttribute('aria-pressed', String(isLight));
    const icon = elements.themeToggle.querySelector('.theme-toggle__icon');
    if (icon) {
      icon.textContent = isLight ? '🔅' : '🔆';
    }
  }

  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors.
    }
  }
}

function init() {
  initTheme();
  elements.retryBtn.addEventListener('click', () => bootstrap(true));
  elements.seasonSelect.addEventListener('change', (event) => {
    activeSeasonId = /** @type {HTMLSelectElement} */ (event.target).value;
    resultsPage = 0;
    leaderboardExpanded = false;
    renderDashboard();
  });

  elements.leaderboardTabs.addEventListener('click', (event) => {
    const button = /** @type {HTMLElement|null} */ (
      event.target instanceof HTMLElement ? event.target.closest('[data-metric]') : null
    );
    if (!button) {
      return;
    }

    activeMetric = /** @type {typeof activeMetric} */ (button.dataset.metric);
    leaderboardExpanded = false;
    renderLeaderboard();
  });

  elements.leaderboardToggleWrap.addEventListener('click', (event) => {
    const button = /** @type {HTMLElement|null} */ (
      event.target instanceof HTMLElement ? event.target.closest('[data-leaderboard-toggle]') : null
    );
    if (!button) {
      return;
    }

    leaderboardExpanded = !leaderboardExpanded;
    renderLeaderboard();
  });

  elements.matchdayHub.addEventListener('click', (event) => {
    const target = /** @type {HTMLElement|null} */ (
      event.target instanceof HTMLElement ? event.target.closest('[data-nav]') : null
    );
    if (!target) {
      return;
    }
    event.preventDefault();
    const section = /** @type {typeof activeSection} */ (target.dataset.nav);
    if (section) {
      navigateToSection(section);
    }
  });

  elements.playerSearch.addEventListener('input', (event) => {
    playerSearchQuery = /** @type {HTMLInputElement} */ (event.target).value.trim();
    renderLeaderboard();
  });

  elements.resultsSearch.addEventListener('input', (event) => {
    resultsSearchQuery = /** @type {HTMLInputElement} */ (event.target).value.trim();
    resultsPage = 0;
    renderResults();
  });

  elements.resultsPagination.addEventListener('click', (event) => {
    const button = /** @type {HTMLElement|null} */ (
      event.target instanceof HTMLElement ? event.target.closest('[data-page]') : null
    );
    if (!button || button.hasAttribute('disabled')) {
      return;
    }

    resultsPage = Number(button.dataset.page);
    renderResults();
  });

  elements.navButtons.forEach((button) => {
    button.addEventListener('click', (event) => {
      event.preventDefault();
      const section = /** @type {typeof activeSection} */ (
        /** @type {HTMLElement} */ (button).dataset.nav
      );
      if (section) {
        navigateToSection(section);
      }
    });
  });

  window.addEventListener('hashchange', syncSectionFromHash);

  bootstrap(false);
}

function initScrollSpy() {
  if (scrollSpyInitialized) {
    updateActiveSectionFromScroll();
    return;
  }

  scrollSpyInitialized = true;

  window.addEventListener(
    'scroll',
    () => {
      if (scrollSpyTicking) {
        return;
      }

      scrollSpyTicking = true;
      window.requestAnimationFrame(() => {
        updateActiveSectionFromScroll();
        scrollSpyTicking = false;
      });
    },
    { passive: true },
  );

  updateActiveSectionFromScroll();
}

function getScrollSpyOffset() {
  const header = document.querySelector('.site-header');
  return (header?.getBoundingClientRect().height ?? 80) + 24;
}

function updateActiveSectionFromScroll() {
  if (elements.dashboard.hidden) {
    return;
  }

  const scrollPosition = window.scrollY + getScrollSpyOffset();
  let current = /** @type {typeof activeSection} */ (NAV_SECTIONS[0]);

  for (const sectionKey of NAV_SECTIONS) {
    const sectionEl = document.getElementById(SECTION_TARGETS[sectionKey]);
    if (!sectionEl) {
      continue;
    }

    const sectionTop = sectionEl.getBoundingClientRect().top + window.scrollY;
    if (sectionTop <= scrollPosition) {
      current = /** @type {typeof activeSection} */ (sectionKey);
    }
  }

  highlightSection(current);
}

function syncSectionFromHash() {
  const hash = window.location.hash.replace('#', '');
  if (hash === 'home' || hash === 'fixtures' || hash === 'stats' || hash === 'results') {
    navigateToSection(hash, false);
  }
}

/** @param {'home'|'fixtures'|'stats'|'results'|'sponsors'} section */
function highlightSection(section) {
  if (activeSection === section) {
    elements.navButtons.forEach((button) => {
      button.classList.toggle('is-active', button.dataset.nav === section);
    });
    return;
  }

  activeSection = section;

  elements.navButtons.forEach((button) => {
    button.classList.toggle('is-active', button.dataset.nav === section);
  });
}

/** @param {'home'|'fixtures'|'stats'|'results'|'sponsors'} section @param {boolean} [updateHash] @param {boolean} [scroll] */
function navigateToSection(section, updateHash = true, scroll = true) {
  highlightSection(section);

  if (scroll) {
    document.getElementById(SECTION_TARGETS[section])?.scrollIntoView({ behavior: 'smooth' });
  }

  if (updateHash) {
    history.replaceState(null, '', `#${section}`);
  }
}

/** @param {'home'|'fixtures'|'stats'|'results'|'sponsors'} section @param {boolean} [updateHash] @param {boolean} [scroll] */
function setActiveSection(section, updateHash = true, scroll = true) {
  navigateToSection(section, updateHash, scroll);
}

/** @returns {DashboardStats} */
function createEmptyDashboardStats() {
  return {
    generatedAt: new Date().toISOString(),
    teamDisplayName: CONFIG.teamMatch,
    fixtures: [],
    currentSeason: {
      id: 'current',
      name: 'Current season',
      active: true,
      players: {},
      teamRecord: {
        played: 0,
        won: 0,
        drawn: 0,
        lost: 0,
        goalsFor: 0,
        goalsAgainst: 0,
      },
      matches: [],
      fixtures: [],
    },
    currentCompetitions: {},
    extraCompetitions: [],
    previousCompetitions: [],
    previousSeasons: {},
  };
}

/** @param {boolean} forceRefresh */
async function bootstrap(forceRefresh) {
  showLoading(true);
  hideError();
  elements.dashboard.hidden = true;

  try {
    const storedPromise = loadStoredSeasonData();

    if (!forceRefresh) {
      const cached = readCache();
      if (cached) {
        currentStats = cached;
        renderAll();
        showLoading(false);
        refreshInBackground();
        return;
      }
    }

    const storedSeasons = await storedPromise;
    if (storedSeasons.current?.season || storedSeasons.completed?.seasons?.length) {
      currentStats = buildStoredStats(storedSeasons);
      renderAll();
      showLoading(false);
    }

    currentStats = await fetchStats(
      (message) => {
        elements.loadingText.textContent = message;
        if (currentStats) {
          showLoading(true);
        }
      },
      storedSeasons,
    );
    writeCache(currentStats);
    renderAll();
    showLoading(false);
  } catch (error) {
    if (currentStats) {
      renderAll();
      showLoading(false);
      return;
    }

    showLoading(false);
    showError(error instanceof Error ? error.message : 'Unable to load data.');
  }
}

async function refreshInBackground() {
  try {
    const storedSeasons = await loadStoredSeasonData();
    const fresh = await fetchStats(undefined, storedSeasons);
    currentStats = fresh;
    writeCache(fresh);
    renderAll();
  } catch {
    // Keep showing cached data if background refresh fails.
  }
}

/** @param {string} url @returns {Promise<object|null>} */
async function loadStoredJson(url) {
  try {
    const response = await fetch(url);
    if (!response.ok) {
      return null;
    }

    return response.json();
  } catch {
    return null;
  }
}

async function loadStoredSeasonData() {
  const [current, completed] = await Promise.all([
    loadStoredJson(CURRENT_SEASON_URL),
    loadStoredJson(COMPLETED_SEASONS_URL),
  ]);

  return { current, completed };
}

/** @param {{ current?: object|null, completed?: object|null }} stored */
function buildStoredStats(stored) {
  const withCurrent = mergeCurrentSeason(
    createEmptyDashboardStats(),
    stored.current,
  );
  return mergeCompletedSeasons(withCurrent, stored.completed);
}

/** @returns {Promise<DashboardStats>} */
async function fetchStats(_onProgress, preloadedStored = null) {
  const storedSeasons = preloadedStored ?? (await loadStoredSeasonData());
  return buildStoredStats(storedSeasons);
}

function renderAll() {
  if (!currentStats) {
    return;
  }

  hideError();
  showLoading(false);
  populateSeasonSelect();
  renderDashboard();
  elements.dashboard.hidden = false;
  initScrollSpy();
  syncSectionFromHash();
  if (!window.location.hash) {
    updateActiveSectionFromScroll();
  }
}

function populateSeasonSelect() {
  if (!currentStats) {
    return;
  }

  const currentOptions = CONFIG.seasons.filter(
    (season) => season.group !== 'completed',
  );
  const completedOptions = CONFIG.seasons.filter(
    (season) => season.group === 'completed',
  );
  const extras = (currentStats.extraCompetitions ?? []).filter(
    (competition) => !CONFIG.seasons.some((season) => season.id === competition.id),
  );
  currentOptions.push(
    ...extras.map((competition) => ({
      id: competition.id,
      label: competition.label,
    })),
  );

  const renderOptions = (options) =>
    options
    .map((season) => {
      const label = season.comingSoon
        ? `${season.label} (coming soon)`
        : season.label;
      const selected = season.id === activeSeasonId ? ' selected' : '';
      const disabled = season.comingSoon ? ' disabled' : '';

      return `<option value="${escapeHtml(season.id)}"${selected}${disabled}>${escapeHtml(label)}</option>`;
    })
    .join('');

  elements.seasonSelect.innerHTML = `
    <optgroup label="2026/27 Competitions">
      ${renderOptions(currentOptions)}
    </optgroup>
    <optgroup label="Completed seasons">
      ${renderOptions(completedOptions)}
    </optgroup>
  `;

  elements.seasonSelect.value = activeSeasonId;
}

/** @param {string} seasonId */
function isComingSoonSeason(seasonId) {
  return CONFIG.seasons.some((season) => season.id === seasonId && season.comingSoon);
}

/** @param {string} [message] */
function renderComingSoonPanel(message = 'Stats for this season will appear here when the season gets underway.') {
  return `<div class="empty-panel"><p class="empty-state">${escapeHtml(message)}</p></div>`;
}

function renderDashboard() {
  renderMatchdayHub();
  renderFixtures();
  renderSummary();
  renderLeagueTable();
  renderLeaderboard();
  renderResults();
}

function renderMatchdayHub() {
  const leagueStats = currentStats?.currentCompetitions?.[CONFIG.defaultSeasonId] ?? null;
  const allStats = currentStats?.currentCompetitions?.['2026-27-all'] ?? leagueStats;
  const nextFixture = (currentStats?.fixtures ?? [])[0] ?? null;
  const recentMatches = allStats?.matches ?? [];
  const latestMatch = recentMatches[0] ?? null;

  const nextCardHtml = nextFixture
    ? `
      <article class="hub-card hub-card--next">
        <div class="hub-card__top">
          <span class="kicker">Next Match</span>
          <span class="hub-comp-pill">${escapeHtml(nextFixture.competitionName)}</span>
        </div>
        <div class="hub-fixture__body">
          <h2 class="hub-fixture__opponent">
            <span class="hub-fixture__vs">vs</span>${escapeHtml(nextFixture.opponent)}
          </h2>
          <div class="hub-fixture__meta">
            <span class="hub-fixture__datetime">${escapeHtml(
              nextFixture.date ? formatDate(nextFixture.date) : 'Date TBC',
            )}${nextFixture.date ? ` · ${escapeHtml(formatTime(nextFixture.date))}` : ''}</span>
            <span>${venueMarkup(nextFixture.isHome)}</span>
          </div>
        </div>
        <div class="hub-form-bar">
          <span class="hub-form-label">Subject to change · check Instagram for updates</span>
        </div>
      </article>
    `
    : `
      <article class="hub-card hub-card--next">
        <div class="hub-card__top">
          <span class="kicker">Next Match</span>
        </div>
        <h2 class="hub-fixture__opponent">Fixture TBC</h2>
        <div class="hub-fixture__meta">
          <span>Check our Instagram for upcoming match details.</span>
        </div>
      </article>
    `;

  const recentForm = recentMatches.slice(0, 5).reverse();
  const formDotsHtml = recentForm
    .map(
      (match) =>
        `<span class="form-dot form-dot--${match.result.toLowerCase()}" title="${escapeHtml(
          `${match.opponent} (${match.scoreline})`,
        )}">${match.result}</span>`,
    )
    .join('');

  const latestCardHtml = latestMatch
    ? `
      <article class="hub-card">
        <div class="hub-card__top">
          <span class="kicker">Latest Result</span>
          <span class="hub-comp-pill">${escapeHtml(latestMatch.competitionName)}</span>
        </div>
        <div class="hub-result__row">
          <div>
            <p class="hub-result__opponent">${escapeHtml(latestMatch.opponent)}</p>
            <p class="hub-result__meta">${escapeHtml(
              latestMatch.date ? formatDate(latestMatch.date) : 'TBC',
            )} · ${venueMarkup(latestMatch.isHome)}</p>
          </div>
          <div class="hub-result__score">
            <span class="result-badge result-badge--${latestMatch.result.toLowerCase()}">${latestMatch.result}</span>
            <span class="hub-result__digits">${escapeHtml(latestMatch.scoreline)}</span>
          </div>
        </div>
        <div class="hub-form-bar">
          <div class="hub-form-dots">
            <span class="hub-form-label">Form (last 5)</span>
            ${formDotsHtml || '<span class="hub-form-label">—</span>'}
          </div>
          <button type="button" class="hub-link" data-nav="results">All results →</button>
        </div>
      </article>
    `
    : '';

  elements.matchdayHub.innerHTML = `${nextCardHtml}${latestCardHtml}`;
}

/** @returns {SeasonBundle|null} */
function getActiveSeasonStats() {
  if (!currentStats || isComingSoonSeason(activeSeasonId)) {
    return null;
  }

  return (
    currentStats.currentCompetitions[activeSeasonId] ??
    currentStats.previousSeasons[activeSeasonId] ??
    null
  );
}

function renderFixtures() {
  const remainingFixtures = (currentStats?.fixtures ?? []).slice(1);

  if (!remainingFixtures.length) {
    elements.moreFixturesWrap.hidden = true;
    elements.fixturesList.innerHTML = '';
    return;
  }

  elements.moreFixturesWrap.hidden = false;
  elements.fixturesList.innerHTML = remainingFixtures
    .map((fixture) => renderFixtureCard(fixture))
    .join('');
}

/** @param {boolean} isHome */
function venueMarkup(isHome) {
  const emoji = isHome ? '🏡' : '✈️';
  const label = isHome ? 'Home' : 'Away';
  return `<span class="venue-label"><span class="venue-label__emoji" aria-hidden="true">${emoji}</span> ${label}</span>`;
}

/** @param {import('./types.js').FixtureSummary} fixture */
function renderFixtureCard(fixture) {
  const date = fixture.date ? formatDate(fixture.date) : 'Date TBC';
  const time = fixture.date ? formatTime(fixture.date) : '';

  return `
    <article class="match-card match-card--fixture">
      <div class="match-card__meta">
        <span>${escapeHtml(date)}${time ? ` · ${escapeHtml(time)}` : ''}</span>
        <span class="match-card__comp">${escapeHtml(fixture.competitionName)}</span>
      </div>
      <div class="match-card__body">
        <div class="match-card__main">
          <p class="match-card__opponent">${escapeHtml(fixture.opponent)}</p>
          <p class="match-card__venue">${venueMarkup(fixture.isHome)}${
            fixture.round && /[A-Za-z/]/.test(fixture.round)
              ? ` · ${escapeHtml(fixture.round)}`
              : ''
          }</p>
        </div>
      </div>
    </article>
  `;
}

function renderResults() {
  if (isComingSoonSeason(activeSeasonId)) {
    elements.resultsPanel.innerHTML = renderComingSoonPanel();
    elements.resultsPagination.hidden = true;
    return;
  }

  const stats = getActiveSeasonStats();

  if (!stats || stats.matches.length === 0) {
    elements.resultsPanel.innerHTML =
      '<div class="empty-panel"><p class="empty-state">No results found for this season.</p></div>';
    elements.resultsPagination.hidden = true;
    return;
  }

  const query = resultsSearchQuery.toLowerCase();
  const filtered = stats.matches.filter((match) => matchMatchesSearch(match, query));

  if (filtered.length === 0) {
    elements.resultsPanel.innerHTML =
      '<div class="empty-panel"><p class="empty-state">No results match that team.</p></div>';
    elements.resultsPagination.hidden = true;
    return;
  }

  const totalPages = Math.ceil(filtered.length / RESULTS_PAGE_SIZE);
  if (resultsPage >= totalPages) {
    resultsPage = Math.max(0, totalPages - 1);
  }

  const pageMatches = filtered.slice(
    resultsPage * RESULTS_PAGE_SIZE,
    resultsPage * RESULTS_PAGE_SIZE + RESULTS_PAGE_SIZE,
  );

  elements.resultsPanel.innerHTML = pageMatches
    .map((match) => renderResultCard(match))
    .join('');

  renderResultsPagination(totalPages, filtered.length);
}

/** @param {number} totalPages @param {number} totalResults */
function renderResultsPagination(totalPages, totalResults) {
  if (totalPages <= 1) {
    elements.resultsPagination.hidden = true;
    return;
  }

  elements.resultsPagination.hidden = false;
  const from = resultsPage * RESULTS_PAGE_SIZE + 1;
  const to = Math.min(totalResults, (resultsPage + 1) * RESULTS_PAGE_SIZE);

  elements.resultsPagination.innerHTML = `
    <button type="button" class="btn btn--ghost" data-page="${resultsPage - 1}"${
      resultsPage === 0 ? ' disabled' : ''
    }>Previous</button>
    <span class="pagination__info">${from}–${to} of ${totalResults}</span>
    <button type="button" class="btn btn--ghost" data-page="${resultsPage + 1}"${
      resultsPage >= totalPages - 1 ? ' disabled' : ''
    }>Next</button>
  `;
}

/** @param {MatchSummary} match */
function renderResultCard(match) {
  const date = match.date ? formatDate(match.date) : 'TBC';
  const scorers = match.goalScorers ?? [];
  const missingScorers = Math.max(0, match.goalsFor - scorers.length);
  const players = getActiveSeasonStats()?.players ?? {};

  const listedScorersHtml =
    scorers.length > 0
      ? scorers
          .map(
            (scorer) => `
        <span class="match-card__scorer">
          <span class="match-card__scorer-icon" aria-hidden="true">⚽</span>
          <span class="match-card__scorer-name">${escapeHtml(playerDisplayName(scorer, players))}</span>
          <span class="match-card__scorer-minute">${scorer.minute}'</span>
        </span>
      `,
          )
          .join('')
      : '';

  const missingScorersHtml =
    missingScorers > 0
      ? `<p class="match-card__scorers-note">${escapeHtml(
          missingScorers === 1
            ? '1 goal — scorer details not recorded by UCFL'
            : `${missingScorers} goals — scorer details not recorded by UCFL`,
        )}</p>`
      : '';

  const scorersHtml =
    listedScorersHtml || missingScorersHtml
      ? `<div class="match-card__scorers">${listedScorersHtml}${missingScorersHtml}</div>`
      : '';

  return `
    <article class="result-card result-${match.result.toLowerCase()}">
      <div class="result-card__main">
        <div class="result-card__info">
          <p class="result-card__opponent">${escapeHtml(match.opponent)}</p>
          <p class="result-card__meta">${escapeHtml(date)} · ${venueMarkup(match.isHome)}</p>
        </div>
        <div class="result-card__score">
          <span class="result-badge result-badge--${match.result.toLowerCase()}">${match.result}</span>
          <span class="result-card__digits">${escapeHtml(match.scoreline)}</span>
        </div>
      </div>
      ${scorersHtml}
    </article>
  `;
}

function renderSummary() {
  if (isComingSoonSeason(activeSeasonId)) {
    elements.summaryCards.innerHTML = renderComingSoonPanel();
    return;
  }

  const stats = getActiveSeasonStats();
  if (!stats) {
    elements.summaryCards.innerHTML =
      '<div class="empty-panel"><p class="empty-state">No data for this season.</p></div>';
    return;
  }

  const { teamRecord, players } = stats;
  const topScorer = sortPlayers(players, 'goals').find((player) => player.goals > 0);

  const cards = [
    { label: 'Played', value: String(teamRecord.played) },
    {
      label: 'Record',
      value: `${teamRecord.won}-${teamRecord.drawn}-${teamRecord.lost}`,
    },
    {
      label: '⚽ For / against',
      value: `${teamRecord.goalsFor}–${teamRecord.goalsAgainst}`,
    },
    {
      label: 'Top scorer',
      value: topScorer
        ? `${playerDisplayName(topScorer)} (${topScorer.goals})`
        : '—',
    },
  ];

  elements.summaryCards.innerHTML = cards
    .map(
      (card) => `
        <article class="summary-card">
          <p class="summary-card__label">${escapeHtml(card.label)}</p>
          <p class="summary-card__value">${escapeHtml(card.value)}</p>
        </article>
      `,
    )
    .join('');
}

function renderLeagueTable() {
  if (activeSeasonId !== CONFIG.defaultSeasonId) {
    elements.leagueTableSection.hidden = true;
    elements.leagueTablePanel.innerHTML = '';
    return;
  }

  const stats = getActiveSeasonStats();
  const standings = stats?.standings ?? [];

  if (standings.length === 0) {
    elements.leagueTableSection.hidden = true;
    elements.leagueTablePanel.innerHTML = '';
    return;
  }

  elements.leagueTableSection.hidden = false;
  const rows = standings
    .map(
      (row) => `
        <tr${row.isTargetTeam ? ' class="is-target-team"' : ''}>
          <td data-label="Pos">${row.position}</td>
          <td data-label="Team">${escapeHtml(row.teamName)}</td>
          <td data-label="P">${row.played}</td>
          <td data-label="W">${row.won}</td>
          <td data-label="D">${row.drawn}</td>
          <td data-label="L">${row.lost}</td>
          <td data-label="Pts"><strong>${row.points}</strong></td>
        </tr>
      `,
    )
    .join('');

  elements.leagueTablePanel.innerHTML = `
    <table class="data-table league-table">
      <thead>
        <tr>
          <th scope="col">Pos</th>
          <th scope="col">Team</th>
          <th scope="col">P</th>
          <th scope="col">W</th>
          <th scope="col">D</th>
          <th scope="col">L</th>
          <th scope="col">Pts</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

function renderLeaderboard() {
  elements.leaderboardTabs.querySelectorAll('[data-metric]').forEach((button) => {
    button.classList.toggle(
      'is-active',
      button.getAttribute('data-metric') === activeMetric,
    );
  });

  if (isComingSoonSeason(activeSeasonId)) {
    elements.leaderboardPanel.innerHTML = renderComingSoonPanel();
    return;
  }

  const stats = getActiveSeasonStats();
  if (!stats) {
    elements.leaderboardPanel.innerHTML =
      '<div class="empty-panel"><p class="empty-state">No data for this season.</p></div>';
    return;
  }

  const metricLabels = {
    goals: 'Goals',
    appearances: 'Apps',
    minutes: 'Minutes',
    yellowCards: 'Yellows',
    redCards: 'Reds',
  };

  const query = playerSearchQuery.toLowerCase();
  const rankedPlayers = rankPlayers(
    sortPlayers(stats.players, activeMetric).filter((player) => player[activeMetric] > 0),
    activeMetric,
  ).filter(
    ({ player }) =>
      !query ||
      player.name.toLowerCase().includes(query) ||
      player.shortName.toLowerCase().includes(query) ||
      (player.displayName ?? '').toLowerCase().includes(query),
  );

  const showAll = leaderboardExpanded || Boolean(query);
  const visiblePlayers = showAll
    ? rankedPlayers
    : rankedPlayers.slice(0, LEADERBOARD_PREVIEW_LIMIT);

  const rows =
    visiblePlayers.length === 0
      ? `<tr class="empty-row"><td colspan="3">${
          query ? 'No players match your search.' : 'No data for this metric.'
        }</td></tr>`
      : visiblePlayers
          .map(({ player, rank }) => {
            const rankClass = rank <= 3 ? ` rank-pill--${rank}` : '';
            return `
              <tr>
                <td data-label="#"><span class="rank-pill${rankClass}">${rank}</span></td>
                <td data-label="Player"><span class="player-name">${escapeHtml(playerDisplayName(player))}</span></td>
                <td data-label="${metricLabels[activeMetric]}">${player[activeMetric]}</td>
              </tr>
            `;
          })
          .join('');

  elements.leaderboardPanel.innerHTML = `
    <table class="data-table leaderboard-table">
      <thead>
        <tr>
          <th>#</th>
          <th>Player</th>
          <th>${metricLabels[activeMetric]}</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>
  `;

  if (!query && rankedPlayers.length > LEADERBOARD_PREVIEW_LIMIT) {
    elements.leaderboardToggleWrap.hidden = false;
    elements.leaderboardToggleWrap.innerHTML = `
      <button type="button" class="btn btn--ghost" data-leaderboard-toggle>
        ${leaderboardExpanded ? 'Show top 10' : `Show all ${rankedPlayers.length} players`}
      </button>
    `;
  } else {
    elements.leaderboardToggleWrap.hidden = true;
    elements.leaderboardToggleWrap.innerHTML = '';
  }
}

/** @param {MatchSummary} match @param {string} query */
function matchMatchesSearch(match, query) {
  if (!query) {
    return true;
  }

  return match.opponent.toLowerCase().includes(query);
}

function showLoading(show) {
  elements.loading.hidden = !show;
}

/** @param {string} message */
function showError(message) {
  elements.error.hidden = false;
  elements.errorText.textContent = message;
}

function hideError() {
  elements.error.hidden = true;
}

/** @returns {DashboardStats|null} */
function readCache() {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) {
      return null;
    }

    const parsed = JSON.parse(raw);
    const ageMinutes = (Date.now() - Date.parse(parsed.cachedAt)) / 60000;
    if (ageMinutes > CONFIG.cacheTtlMinutes) {
      return null;
    }

    return parsed.data;
  } catch {
    return null;
  }
}

/** @param {DashboardStats} data */
function writeCache(data) {
  sessionStorage.setItem(
    CACHE_KEY,
    JSON.stringify({
      cachedAt: new Date().toISOString(),
      data,
    }),
  );
}

/** @param {string} iso */
function formatDate(iso) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
  }).format(new Date(iso));
}

/** @param {string} iso */
function formatTime(iso) {
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

/** @param {string} value */
function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
