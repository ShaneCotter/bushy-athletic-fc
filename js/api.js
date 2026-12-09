import { CONFIG } from './config.js';

const API_BASE = 'https://api-fai.analyticom.de/api/live';

/**
 * @param {string} path
 * @param {Record<string, string|number>} [params]
 */
async function apiFetch(path, params = {}) {
  const url = new URL(`${API_BASE}${path}`);
  url.searchParams.set('organizationIdFilter', String(CONFIG.organizationId));
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, String(value));
  }

  const response = await fetch(url, {
    headers: {
      API_KEY: CONFIG.apiKey,
    },
  });

  if (!response.ok) {
    throw new Error(`API request failed (${response.status}): ${path}`);
  }

  return response.json();
}

const CLUBFORCE_STORE_URL = 'https://apicm.clubforce.com/v2/store';
const MATCH_DETAIL_FALLBACK_STORES = ['leinsterfa'];

/** @type {Promise<{ api_key: string, organization_id: number }|null>|null} */
let matchDetailFallbackPromise = null;

async function loadMatchDetailFallback() {
  if (!matchDetailFallbackPromise) {
    matchDetailFallbackPromise = (async () => {
      for (const slug of MATCH_DETAIL_FALLBACK_STORES) {
        const response = await fetch(`${CLUBFORCE_STORE_URL}/${slug}`).catch(
          () => null,
        );
        if (!response?.ok) {
          continue;
        }
        const store = await response.json();
        if (store?.comet?.api_key && store?.comet?.organization_id) {
          return store.comet;
        }
      }
      return null;
    })();
  }

  return matchDetailFallbackPromise;
}

/**
 * Historic UCFL matches often 404 against the current org, but the events
 * still exist under another Clubforce store (e.g. Leinster FA).
 * @param {string} path
 */
async function apiFetchMatchDetail(path) {
  try {
    return await apiFetch(path);
  } catch (error) {
    const comet = await loadMatchDetailFallback();
    if (!comet) {
      throw error;
    }

    const url = new URL(`${API_BASE}${path}`);
    url.searchParams.set(
      'organizationIdFilter',
      String(comet.organization_id),
    );
    const response = await fetch(url, {
      headers: { API_KEY: comet.api_key },
    });
    if (!response.ok) {
      throw error;
    }
    return response.json();
  }
}

/**
 * @param {object} team
 */
export function isTargetTeam(team) {
  if (CONFIG.teamId != null) {
    return team?.id === CONFIG.teamId;
  }

  if (team?.name?.includes(CONFIG.teamMatch)) {
    return true;
  }

  return Boolean(team.parent?.name?.includes(CONFIG.teamMatch));
}

/**
 * @param {object} match
 */
export function isTeamMatch(match) {
  return isTargetTeam(match.homeTeam) || isTargetTeam(match.awayTeam);
}

/**
 * @param {object} match
 */
export function getTeamSide(match) {
  if (isTargetTeam(match.homeTeam)) {
    return 'home';
  }

  if (isTargetTeam(match.awayTeam)) {
    return 'away';
  }

  return null;
}

const IN_PROGRESS_STATUSES = new Set([
  'LIVE',
  'IN_PLAY',
  'FIRST_HALF',
  'HALF_TIME',
  'SECOND_HALF',
  'EXTRA_TIME',
  'PENALTIES',
  'BREAK',
]);

const UNPLAYED_STATUSES = new Set([
  'CANCELED',
  'CANCELLED',
  'POSTPONED',
  'ABANDONED',
  'SUSPENDED',
  'NOT_PLAYED',
]);

const COMPLETED_STATUSES = new Set(['PLAYED', 'FINISHED', 'OFFICIAL']);
const COMPLETED_GRACE_MS = 4 * 60 * 60 * 1000;

/**
 * @param {object} match
 */
export function hasRecordedScore(match) {
  return (
    Number.isFinite(match?.homeTeamResult?.current) &&
    Number.isFinite(match?.awayTeamResult?.current)
  );
}

/**
 * @param {object} match
 */
export function isMatchInProgress(match) {
  const status = String(match?.liveStatus ?? '').toUpperCase();
  if (IN_PROGRESS_STATUSES.has(status)) {
    return true;
  }

  // Within 4 hours of kickoff and not yet finalized as PLAYED.
  const kickoff = match?.dateTimeUTC;
  if (
    !COMPLETED_STATUSES.has(status) &&
    !UNPLAYED_STATUSES.has(status) &&
    Number.isFinite(kickoff)
  ) {
    const elapsed = Date.now() - kickoff;
    if (elapsed >= 0 && elapsed < COMPLETED_GRACE_MS) {
      return true;
    }
  }

  return false;
}

/**
 * Determine whether a match is definitively completed with uploaded data.
 * Prevents mid-game snapshots, canceled/postponed games, and unplayed
 * scheduled matches from being stored (or turned into false 0-0 draws).
 *
 * @param {object} match
 * @param {{ lineups?: object|null, events?: object[] }} [details]
 */
export function isCompletedMatch(match, details = null) {
  if (!match) {
    return false;
  }

  const status = String(match.liveStatus ?? '').toUpperCase();
  if (UNPLAYED_STATUSES.has(status) || IN_PROGRESS_STATUSES.has(status)) {
    return false;
  }

  if (!hasRecordedScore(match)) {
    return false;
  }

  if (COMPLETED_STATUSES.has(status)) {
    return true;
  }

  // Fallback for amateur-league matches where scores/lineups/events were
  // uploaded after full time, but the admin left liveStatus as SCHEDULED.
  const kickoff = match.dateTimeUTC;
  if (!Number.isFinite(kickoff) || Date.now() - kickoff < COMPLETED_GRACE_MS) {
    return false;
  }

  const side = getTeamSide(match);
  const hasLineup = Boolean(
    side && (details?.lineups?.[side]?.players?.length ?? 0) > 0,
  );
  const hasEvents =
    Array.isArray(details?.events) && details.events.length > 0;
  const hasResultFlag = ['W', 'D', 'L'].includes(
    String(match.result ?? '').toUpperCase(),
  );
  const isZeroZero =
    match.homeTeamResult.current === 0 && match.awayTeamResult.current === 0;

  if (isZeroZero) {
    return hasLineup || hasEvents;
  }

  return hasLineup || hasEvents || hasResultFlag;
}

/**
 * @param {object} match
 */
export function isFutureMatch(match) {
  if (!match.dateTimeUTC) {
    return false;
  }

  const status = String(match.liveStatus ?? '').toUpperCase();
  if (UNPLAYED_STATUSES.has(status)) {
    return false;
  }

  return match.dateTimeUTC > Date.now();
}

/**
 * @param {number} concurrency
 */
export function createPool(concurrency) {
  let active = 0;
  /** @type {Array<() => void>} */
  const queue = [];

  const runNext = () => {
    if (active >= concurrency || queue.length === 0) {
      return;
    }

    active += 1;
    const next = queue.shift();
    next?.();
  };

  return (task) =>
    new Promise((resolve, reject) => {
      const run = async () => {
        try {
          resolve(await task());
        } catch (error) {
          reject(error);
        } finally {
          active -= 1;
          runNext();
        }
      };

      queue.push(run);
      runNext();
    });
}

/**
 * @param {object} competition
 * @returns {Promise<boolean>}
 */
async function competitionIncludesTeam(competition) {
  try {
    const table = await apiFetch(`/competition/${competition.id}/table/official`);
    if (table.standings?.some((row) => isTargetTeam(row.team))) {
      return true;
    }
  } catch {
    // Some competitions have no league table.
  }

  const [past, future] = await Promise.all([
    apiFetch(`/competition/${competition.id}/matches/paginated/past/1`, {
      pageSize: 20,
      page: 1,
    }).catch(() => ({ result: [] })),
    apiFetch(`/competition/${competition.id}/matches/paginated/future/1`, {
      pageSize: 20,
      page: 1,
    }).catch(() => ({ result: [] })),
  ]);

  return (
    past.result.some(isTeamMatch) ||
    (future.result ?? []).some(isTeamMatch)
  );
}

/**
 * @param {object[]} competitions
 * @param {(message: string) => void} [onProgress]
 */
async function discoverTeamCompetitions(competitions, onProgress) {
  const pool = createPool(6);
  let checked = 0;

  const results = await Promise.all(
    competitions.map((competition) =>
      pool(async () => {
        checked += 1;
        onProgress?.(`Checking competitions (${checked}/${competitions.length})…`);
        const included = await competitionIncludesTeam(competition);
        return included ? competition : null;
      }),
    ),
  );

  return results.filter(Boolean);
}

/**
 * @param {object} competition
 */
async function fetchAllPastTeamMatches(competition) {
  /** @type {object[]} */
  const matches = [];
  let page = 1;

  while (true) {
    const past = await apiFetch(
      `/competition/${competition.id}/matches/paginated/past/1`,
      { pageSize: 100, page },
    );
    const batch = past.result.filter(isTeamMatch);
    matches.push(...batch);

    if (!past.result.length || past.result.length < 100) {
      break;
    }

    page += 1;
  }

  return matches;
}

/**
 * @param {object[]} competitions
 * @param {object[]} matches
 * @param {(message: string) => void} [onProgress]
 */
async function fetchMatchDetails(competitions, matches, onProgress) {
  const competitionById = new Map(competitions.map((comp) => [comp.id, comp]));
  const pool = createPool(4);

  const candidates = matches.filter((match) => {
    const status = String(match.liveStatus ?? '').toUpperCase();
    if (UNPLAYED_STATUSES.has(status)) {
      onProgress?.(
        `Skipping unplayed match ${match.id} (${status}): ${match.homeTeam?.name} vs ${match.awayTeam?.name}`,
      );
      return false;
    }
    if (isMatchInProgress(match)) {
      onProgress?.(
        `Skipping in-progress match ${match.id} (${status}): ${match.homeTeam?.name} vs ${match.awayTeam?.name}`,
      );
      return false;
    }
    if (!hasRecordedScore(match)) {
      onProgress?.(
        `Skipping match ${match.id} with no recorded score (${status}): ${match.homeTeam?.name} vs ${match.awayTeam?.name}`,
      );
      return false;
    }
    return true;
  });

  let processed = 0;

  const details = await Promise.all(
    candidates.map((match) =>
      pool(async () => {
        processed += 1;
        onProgress?.(`Loading match ${processed} of ${candidates.length}…`);

        const competition =
          competitionById.get(match.competition?.id) ??
          competitionById.get(match.competitionId) ??
          match.competition;

        const [lineups, events] = await Promise.all([
          apiFetchMatchDetail(`/match/${match.id}/lineups`).catch(() => null),
          apiFetchMatchDetail(`/match/${match.id}/events`).catch(() => []),
        ]);

        return {
          competition,
          match,
          lineups,
          events: Array.isArray(events) ? events : [],
        };
      }),
    ),
  );

  return details.filter((entry) => {
    if (isCompletedMatch(entry.match, entry)) {
      return true;
    }
    onProgress?.(
      `Skipping incomplete match ${entry.match.id} (${entry.match.liveStatus}): ${entry.match.homeTeam?.name} vs ${entry.match.awayTeam?.name}`,
    );
    return false;
  });
}

/**
 * @param {object[]} competitions
 * @param {(message: string) => void} [onProgress]
 */
async function fetchFutureFixtures(competitions, onProgress) {
  /** @type {{ competition: object, match: object }[]} */
  const fixtureEntries = [];

  for (const competition of competitions) {
    onProgress?.(`Checking upcoming fixtures for ${competition.name}…`);

    const future = await apiFetch(
      `/competition/${competition.id}/matches/paginated/future/1`,
      { pageSize: 100, page: 1 },
    ).catch(() => ({ result: [] }));

    for (const match of future.result ?? []) {
      if (!isTeamMatch(match) || !isFutureMatch(match)) {
        continue;
      }

      fixtureEntries.push({ competition, match });
    }
  }

  return fixtureEntries;
}

/**
 * All past or future matches for the configured Bushy side, across every
 * competition Clubforce attaches to that team (league, cups, shields).
 * @param {'past'|'future'} kind
 */
async function fetchAllTeamMatches(kind) {
  if (CONFIG.teamId == null) {
    return [];
  }

  /** @type {object[]} */
  const matches = [];
  let page = 1;

  while (true) {
    const data = await apiFetch(
      `/team/${CONFIG.teamId}/matches/paginated/${kind}/1`,
      { pageSize: 100, page },
    ).catch(() => ({ result: [] }));
    const batch = data.result ?? [];
    matches.push(...batch);

    if (batch.length < 100) {
      break;
    }

    page += 1;
  }

  return matches;
}

function competitionFromMatch(match) {
  return (
    match.competition ?? {
      id: match.competitionId,
      name: match.competitionName ?? 'Unknown competition',
    }
  );
}

/** @param {object[]} leagueMatchDetails */
function currentSeasonStartMs(leagueMatchDetails) {
  const dates = leagueMatchDetails
    .map((entry) => entry.match?.dateTimeUTC)
    .filter((value) => Number.isFinite(value));

  if (dates.length === 0) {
    const now = new Date();
    const year = now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
    return Date.UTC(year, 6, 1);
  }

  const first = new Date(Math.min(...dates));
  const year =
    first.getUTCMonth() >= 6 ? first.getUTCFullYear() : first.getUTCFullYear() - 1;
  return Date.UTC(year, 6, 1);
}

/** @param {(message: string) => void} [onProgress] */
export async function loadDashboardData(onProgress) {
  const report = (message) => onProgress?.(message);

  report('Loading competitions…');
  const activeCompetitions = await apiFetch('/competition/list/active');

  report('Finding current season competitions…');
  const currentCompetitions = await discoverTeamCompetitions(
    activeCompetitions,
    report,
  );

  report('Loading upcoming fixtures…');
  const fixtureEntries = await fetchFutureFixtures(currentCompetitions, report);

  report('Loading current season results…');
  const currentMatches = (
    await Promise.all(
      currentCompetitions.map((competition) => fetchAllPastTeamMatches(competition)),
    )
  ).flat();

  const currentMatchDetails = await fetchMatchDetails(
    currentCompetitions,
    currentMatches,
    report,
  );

  report('Calculating stats…');

  return {
    currentCompetitions,
    previousCompetitions: [],
    fixtureEntries,
    currentMatchDetails,
  };
}

/**
 * Load one named active competition, including results, fixtures, and table.
 * @param {string} competitionName
 * @param {(message: string) => void} [onProgress]
 */
export async function loadCurrentCompetitionData(competitionName, onProgress) {
  const report = (message) => onProgress?.(message);

  report('Loading current competitions…');
  const activeCompetitions = await apiFetch('/competition/list/active');
  const competition = activeCompetitions.find(
    (entry) => entry.name === competitionName,
  );

  if (!competition) {
    throw new Error(`Active competition not found: ${competitionName}`);
  }

  report(`Loading ${competition.name} results…`);
  const matches = await fetchAllPastTeamMatches(competition);
  const matchDetails = await fetchMatchDetails(
    [competition],
    matches,
    report,
  );

  report(`Loading ${competition.name} fixtures…`);
  const fixtureEntries = await fetchFutureFixtures([competition], report);

  report(`Loading ${competition.name} table…`);
  const table = await apiFetch(
    `/competition/${competition.id}/table/official`,
  ).catch(() => ({ standings: [] }));

  return {
    competition,
    matchDetails,
    fixtureEntries,
    table,
  };
}

/**
 * Find other current competitions this team is in (cups, etc.) from the
 * team schedule. Clubforce's competition list for UCFL does not include
 * LFA cups, but `/team/{id}/matches` does.
 * @param {object} leagueCompetition
 * @param {object[]} leagueMatchDetails
 * @param {(message: string) => void} [onProgress]
 */
export async function discoverAdditionalTeamCompetitions(
  leagueCompetition,
  leagueMatchDetails,
  onProgress,
) {
  const report = (message) => onProgress?.(message);
  report('Loading team schedule across competitions…');

  const [futureMatches, pastMatches] = await Promise.all([
    fetchAllTeamMatches('future'),
    fetchAllTeamMatches('past'),
  ]);

  const leagueId = String(leagueCompetition.id);
  const seasonStart = currentSeasonStartMs(leagueMatchDetails);

  /** @type {Map<string, { competition: object, past: object[], future: object[] }>} */
  const extraById = new Map();

  const consider = (match, bucket) => {
    const competition = competitionFromMatch(match);
    if (!competition?.id || String(competition.id) === leagueId) {
      return;
    }

    const key = String(competition.id);
    if (!extraById.has(key)) {
      extraById.set(key, { competition, past: [], future: [] });
    }
    extraById.get(key)[bucket].push(match);
  };

  for (const match of futureMatches) {
    consider(match, 'future');
  }

  for (const match of pastMatches) {
    if ((match.dateTimeUTC ?? 0) < seasonStart) {
      continue;
    }
    consider(match, 'past');
  }

  /** @type {{ competition: object, match: object }[]} */
  const upcomingFixtureEntries = futureMatches
    .filter((match) => isTeamMatch(match) && isFutureMatch(match))
    .map((match) => ({
      competition: competitionFromMatch(match),
      match,
    }));

  const others = [];

  for (const extra of extraById.values()) {
    report(`Found additional competition: ${extra.competition.name}`);
    const matchDetails = await fetchMatchDetails(
      [extra.competition],
      extra.past,
      report,
    );
    const fixtureEntries = extra.future
      .filter((match) => isTeamMatch(match) && isFutureMatch(match))
      .map((match) => ({
        competition: extra.competition,
        match,
      }));

    others.push({
      competition: extra.competition,
      matchDetails,
      fixtureEntries,
    });
  }

  return { others, upcomingFixtureEntries };
}

/**
 * @param {(message: string) => void} [onProgress]
 * @returns {Promise<object[]>}
 */
export async function discoverPreviousCompetitions(onProgress) {
  const report = (message) => onProgress?.(message);
  report('Searching previous seasons…');

  const wantedNames = new Set(CONFIG.completedSeasonNames ?? []);
  const wantedIds = new Set(
    (CONFIG.seasons ?? [])
      .filter((season) => season.group === 'completed')
      .map((season) => String(season.id)),
  );

  const pastMatches = await fetchAllTeamMatches('past');
  /** @type {Map<string, object>} */
  const competitions = new Map();

  for (const match of pastMatches) {
    const competition = competitionFromMatch(match);
    if (!competition?.id) {
      continue;
    }
    const id = String(competition.id);
    const name = competition.name ?? '';
    if (!wantedIds.has(id) && !wantedNames.has(name)) {
      continue;
    }
    if (!competitions.has(id)) {
      competitions.set(id, competition);
    }
  }

  return [...competitions.values()];
}

/**
 * @param {object} competition
 * @param {(message: string) => void} [onProgress]
 */
export async function loadPreviousCompetitionData(competition, onProgress) {
  const report = (message) => onProgress?.(message);

  report(`Loading ${competition.name}…`);
  const pastMatches = await fetchAllTeamMatches('past');
  const matches = pastMatches.filter(
    (match) =>
      String(competitionFromMatch(match).id) === String(competition.id),
  );
  const matchDetails = await fetchMatchDetails([competition], matches, report);
  report('Calculating stats…');

  return matchDetails;
}

/**
 * @param {object[]} matchDetails
 * @returns {number[]}
 */
export function collectPersonIdsFromMatchDetails(matchDetails) {
  /** @type {Set<number>} */
  const personIds = new Set();

  for (const { match, lineups } of matchDetails) {
    if (!lineups) {
      continue;
    }

    const side = getTeamSide(match);
    if (!side) {
      continue;
    }

    for (const player of lineups[side]?.players ?? []) {
      if (player.personId) {
        personIds.add(player.personId);
      }
    }
  }

  return [...personIds];
}

/**
 * @param {number} personId
 * @param {number|string} competitionId
 */
async function fetchOfficialCompetitionStat(personId, competitionId) {
  const [profile, statsList] = await Promise.all([
    apiFetch(`/player/${personId}`).catch(() => null),
    apiFetch(`/player/${personId}/stats`).catch(() => []),
  ]);

  if (!Array.isArray(statsList)) {
    return null;
  }

  const stat = statsList.find(
    (entry) => String(entry.competition?.id) === String(competitionId),
  );

  if (!stat || !profile) {
    return null;
  }

  return {
    player: {
      personId,
      name: profile.name ?? profile.shortName ?? 'Unknown',
      shortName: profile.shortName ?? profile.name ?? 'Unknown',
      shirtNumber: null,
      goals: stat.goals ?? 0,
      appearances: stat.matchesPlayed ?? 0,
      minutes: stat.minutesPlayed ?? 0,
      yellowCards: stat.yellowCards ?? 0,
      redCards: stat.redCards ?? 0,
      assists: stat.assists ?? 0,
    },
    insight: {
      personId,
      name: profile.name ?? profile.shortName ?? 'Unknown',
      shortName: profile.shortName ?? profile.name ?? 'Unknown',
      minutesPlayed: stat.minutesPlayed ?? 0,
      matchesPlayed: stat.matchesPlayed ?? 0,
      fullMatchesPlayed: stat.fullMatchesPlayed ?? 0,
      goals: stat.goals ?? 0,
      assists: stat.assists ?? 0,
      penalties: stat.penalties ?? 0,
      ownGoals: stat.ownGoals ?? 0,
      yellowCards: stat.yellowCards ?? 0,
      redCards: stat.redCards ?? 0,
      captain: stat.captain ?? 0,
    },
  };
}

/**
 * @param {number|string} competitionId
 * @param {number[]} personIds
 * @param {(message: string) => void} [onProgress]
 */
export async function fetchOfficialPlayerStatsForCompetition(
  competitionId,
  personIds,
  onProgress,
) {
  /** @type {Record<string, import('./types.js').PlayerStats>} */
  const players = {};
  /** @type {object[]} */
  const insights = [];
  const pool = createPool(6);
  let processed = 0;

  await Promise.all(
    personIds.map((personId) =>
      pool(async () => {
        processed += 1;
        onProgress?.(`Loading official player stats (${processed}/${personIds.length})…`);

        const stats = await fetchOfficialCompetitionStat(personId, competitionId);
        if (stats) {
          players[String(personId)] = stats.player;
          insights.push(stats.insight);
        }
      }),
    ),
  );

  return { players, insights };
}

/**
 * @param {import('./types.js').CompetitionStats} competitionStats
 * @param {object} competition
 * @param {object[]} matchDetails
 * @param {(message: string) => void} [onProgress]
 */
export async function enrichCompetitionWithOfficialStats(
  competitionStats,
  competition,
  matchDetails,
  onProgress,
) {
  const lineupPlayers = competitionStats.players;
  const personIds = collectPersonIdsFromMatchDetails(matchDetails);
  if (personIds.length === 0) {
    return [];
  }

  const official = await fetchOfficialPlayerStatsForCompetition(
    competition.id,
    personIds,
    onProgress,
  );

  for (const insight of official.insights) {
    const lineup = lineupPlayers[String(insight.personId)];
    insight.lineupAppearanceEvidence = lineup?.appearances ?? 0;
  }

  const officialTotalApps = Object.values(official.players).reduce(
    (sum, player) => sum + (player.appearances ?? 0),
    0,
  );
  const lineupTotalApps = Object.values(lineupPlayers).reduce(
    (sum, player) => sum + (player.appearances ?? 0),
    0,
  );

  if (officialTotalApps > 0) {
    competitionStats.players = official.players;
  } else if (lineupTotalApps > 0) {
    // Official /player/{id}/stats stays at 0 until Clubforce flips a match to PLAYED.
    // Keep lineup-derived appearances/minutes/goals and merge any official cards.
    for (const [id, player] of Object.entries(lineupPlayers)) {
      const off = official.players[id];
      if (!off) {
        continue;
      }
      player.yellowCards = Math.max(player.yellowCards ?? 0, off.yellowCards ?? 0);
      player.redCards = Math.max(player.redCards ?? 0, off.redCards ?? 0);
    }
  } else if (Object.keys(official.players).length > 0) {
    competitionStats.players = official.players;
  }

  return official.insights.sort((a, b) =>
    String(a.name).localeCompare(String(b.name)),
  );
}

export { CONFIG };
