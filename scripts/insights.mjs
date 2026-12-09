import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { getTeamSide } from '../js/api.js';

/**
 * @param {object} event
 */
function simplifyEvent(event) {
  return {
    minute: event.minuteFull ?? event.minute ?? null,
    type: event.eventType?.fcdName ?? event.eventType?.name ?? null,
    personId: event.player?.personId ?? null,
    playerName: event.player?.name ?? event.player?.shortName ?? null,
    homeTeam: Boolean(event.homeTeam),
  };
}

/**
 * @param {object} lineupSide
 */
function simplifyLineup(lineupSide) {
  const players = lineupSide?.players ?? [];
  return {
    starters: players
      .filter((player) => player.starting)
      .map((player) => ({
        personId: player.personId,
        name: player.name ?? player.shortName,
        shirtNumber: player.shirtNumber ?? null,
      })),
    substitutes: players
      .filter((player) => !player.starting)
      .map((player) => ({
        personId: player.personId,
        name: player.name ?? player.shortName,
        shirtNumber: player.shirtNumber ?? null,
      })),
  };
}

/**
 * @param {object} event
 */
function isGoalEvent(event) {
  const type = String(event.type ?? '').toUpperCase();
  return type === 'GOAL' || type === 'PENALTY' || type.includes('OWN');
}

function eventBenefitsHome(event) {
  const type = String(event.type ?? '').toUpperCase();
  const playerOnHome = Boolean(event.homeTeam);
  // Clubforce tags own goals with the team that put it in their own net.
  if (type.includes('OWN')) {
    return !playerOnHome;
  }
  return playerOnHome;
}

/**
 * Goal timestamps for analysis. Not used by the public website.
 *
 * @param {object[]} events
 * @param {'home'|'away'|null} teamSide
 * @param {'scored'|'conceded'} direction
 */
function collectGoalTimestamps(events, teamSide, direction) {
  if (!teamSide) {
    return [];
  }

  const teamIsHome = teamSide === 'home';
  return events
    .filter((event) => isGoalEvent(event))
    .filter((event) => {
      const bushyScored = eventBenefitsHome(event) === teamIsHome;
      return direction === 'conceded' ? !bushyScored : bushyScored;
    })
    .sort((a, b) => (a.minute ?? 0) - (b.minute ?? 0))
    .map((event) => ({
      minute: event.minute,
      type: event.type,
      personId: event.personId,
      playerName: event.playerName,
      ownGoal: String(event.type ?? '').toUpperCase().includes('OWN'),
    }));
}

/**
 * @param {object[]} matchDetails
 */
export function buildMatchInsights(matchDetails) {
  return matchDetails.map(({ match, lineups, events, competition }) => {
    const side = getTeamSide(match);
    const simplifiedEvents = (Array.isArray(events) ? events : []).map(
      simplifyEvent,
    );
    const homeGoals =
      match.homeTeamResult?.current ?? match.homeGoals ?? match.result?.home ?? null;
    const awayGoals =
      match.awayTeamResult?.current ?? match.awayGoals ?? match.result?.away ?? null;
    const goalsScored = collectGoalTimestamps(simplifiedEvents, side, 'scored');
    const goalsConceded = collectGoalTimestamps(
      simplifiedEvents,
      side,
      'conceded',
    );
    const officialAgainst =
      side === 'home' ? awayGoals : side === 'away' ? homeGoals : null;

    return {
      matchId: match.id,
      competitionId: competition?.id ?? match.competition?.id,
      competitionName: competition?.name ?? match.competition?.name,
      date: match.dateTimeUTC
        ? new Date(match.dateTimeUTC).toISOString()
        : null,
      round: match.round ?? null,
      homeTeam: match.homeTeam?.name,
      awayTeam: match.awayTeam?.name,
      homeGoals,
      awayGoals,
      teamSide: side,
      goalsScored,
      goalsConceded,
      goalsConcededMissing:
        officialAgainst == null
          ? null
          : Math.max(0, Number(officialAgainst) - goalsConceded.length),
      events: simplifiedEvents,
      lineup: side ? simplifyLineup(lineups?.[side]) : null,
    };
  });
}

/**
 * @param {string} outPath
 * @param {object} payload
 */
export function writeInsights(outPath, payload) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(
    outPath,
    `${JSON.stringify(
      {
        note: 'Extra Clubforce data for occasional team analysis. Not loaded by the public website.',
        generatedAt: new Date().toISOString(),
        ...payload,
      },
      null,
      2,
    )}\n`,
  );
}
