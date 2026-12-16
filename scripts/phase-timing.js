/**
 * Phase timing mode — one observational stopwatch per lifecycle phase.
 *
 * A phase's stopwatch runs while that phase is open and still has turns to
 * take. It stops when every turn is resolved or the phase is left, and resumes
 * if the same phase instance becomes actionable again (e.g. a reopened turn).
 * Records live in `activationTiming.phases`, beside the individual records.
 *
 * Pure helpers only: callers supply the lifecycle snapshot and clock.
 */

import { MAX_ACTIVATION_SEGMENT_MS, formatActivationDuration } from "./activation-timing.js";
import { tr } from "./i18n.js";

export const MAX_PHASE_RECORDS = 300;
const PHASE_KINDS = new Set(["vanguard", "enemy", "rearguard", "hazard"]);

function plainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nonnegativeInteger(value, fallback = 0) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return fallback;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(numeric));
}

function timestamp(value) {
  if (value == null || value === "") return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  return Math.floor(numeric);
}

function label(value, fallback = "Combatant") {
  const text = String(value ?? "").trim();
  return text ? text.slice(0, 120) : fallback;
}

export function normalizeParticipant(participant) {
  const source = plainObject(participant) ? participant : {};
  return {
    id: String(source.id ?? "").trim(),
    label: label(source.label),
    side: source.side === "party" ? "party" : "enemy",
  };
}

export function normalizePhaseRecord(record) {
  const source = plainObject(record) ? record : {};
  const participants = [];
  const seen = new Set();
  for (const raw of Array.isArray(source.participants) ? source.participants : []) {
    const participant = normalizeParticipant(raw);
    if (!participant.id || seen.has(participant.id)) continue;
    seen.add(participant.id);
    participants.push(participant);
  }
  return {
    id: String(source.id ?? "").trim(),
    phase: PHASE_KINDS.has(source.phase) ? source.phase : "vanguard",
    round: Math.max(1, nonnegativeInteger(source.round, 1)),
    totalMs: nonnegativeInteger(source.totalMs),
    activeSince: timestamp(source.activeSince),
    participants,
  };
}

export function normalizePhaseRecords(records) {
  if (!Array.isArray(records)) return [];
  return records
    .map(normalizePhaseRecord)
    .filter((record) => record.id)
    .slice(-MAX_PHASE_RECORDS);
}

function elapsedSince(activeSince, now) {
  const stopAt = timestamp(now);
  const raw = stopAt == null || activeSince == null ? 0 : stopAt - activeSince;
  return Math.min(MAX_ACTIVATION_SEGMENT_MS, Math.max(0, Number.isFinite(raw) ? Math.floor(raw) : 0));
}

function stopRecord(record, now) {
  if (record.activeSince == null) return false;
  record.totalMs = nonnegativeInteger(record.totalMs + elapsedSince(record.activeSince, now));
  record.activeSince = null;
  return true;
}

/** Stop every running phase stopwatch. */
export function stopAllPhaseTiming(records, { now = Date.now() } = {}) {
  const next = normalizePhaseRecords(records);
  let changed = false;
  for (const record of next) changed = stopRecord(record, now) || changed;
  return { records: next, changed };
}

/**
 * Bring phase stopwatches in line with the current lifecycle.
 *
 * @param {object[]} records          existing `activationTiming.phases`
 * @param {object}   options
 * @param {object|null} options.current  `{ id, phase, round, open, actionable, participants }`
 *        for the current lifecycle phase, or null when no lifecycle phase is current.
 *        `open` — lifecycle accepts actions; `actionable` — someone still has a turn.
 * @param {boolean}  options.enabled   phase timing mode is active
 */
export function reconcilePhaseTiming(records, { current = null, enabled = true, now = Date.now() } = {}) {
  const next = normalizePhaseRecords(records);
  let changed = false;
  const currentId = enabled && current?.id ? String(current.id) : null;

  for (const record of next) {
    if (record.id !== currentId) changed = stopRecord(record, now) || changed;
  }
  if (!currentId) return { records: next, changed };

  const incoming = (current.participants ?? []).map(normalizeParticipant).filter((p) => p.id);
  let record = next.find((entry) => entry.id === currentId);
  if (!record) {
    // Empty phases are not timed: nobody took part in them.
    if (!incoming.length || !current.open) return { records: next, changed };
    record = normalizePhaseRecord({
      id: currentId,
      phase: current.phase,
      round: current.round,
      participants: incoming,
    });
    next.push(record);
    if (next.length > MAX_PHASE_RECORDS) next.splice(0, next.length - MAX_PHASE_RECORDS);
    changed = true;
  } else {
    // Keep everyone who was ever in this phase (a Delay removes them from the roster).
    const known = new Set(record.participants.map((p) => p.id));
    for (const participant of incoming) {
      if (known.has(participant.id)) continue;
      record.participants.push(participant);
      changed = true;
    }
  }

  const shouldRun = Boolean(current.open && current.actionable);
  if (shouldRun && record.activeSince == null) {
    record.activeSince = timestamp(now) ?? 0;
    changed = true;
  } else if (!shouldRun) {
    changed = stopRecord(record, now) || changed;
  }
  return { records: next, changed };
}

export function phaseDurationMs(record, now = Date.now()) {
  const normalized = normalizePhaseRecord(record);
  return nonnegativeInteger(normalized.totalMs + elapsedSince(normalized.activeSince, normalized.activeSince == null ? null : now));
}

export function findPhaseRecord(records, phaseInstanceId) {
  if (!phaseInstanceId || !Array.isArray(records)) return null;
  return records.find((record) => record?.id === String(phaseInstanceId)) ?? null;
}

const PHASE_LABELS = {
  vanguard: ["NDI.Phase.Vanguard", "Vanguard"],
  enemy: ["NDI.Phase.Enemy", "Enemy"],
  rearguard: ["NDI.Phase.Rearguard", "Rearguard"],
};

export function phaseRecordLabel(record) {
  const [key, fallback] = PHASE_LABELS[record.phase] ?? [null, record.phase];
  return tr("NDI.PhaseSummary.PhaseRound", "{phase} · Round {round}", {
    phase: key ? tr(key, fallback) : fallback,
    round: record.round,
  });
}

/**
 * Summary for the end-of-combat card. Party phases are Vanguard and Rearguard;
 * a player's time is the total of the party phases they were part of.
 */
export function buildPhaseTimingSummary(records, { now = Date.now() } = {}) {
  const timed = normalizePhaseRecords(records)
    .map((record) => ({ ...record, durationMs: phaseDurationMs(record, now) }))
    .filter((record) => record.participants.length > 0 && record.durationMs > 0);

  const partyPhases = timed.filter((record) => record.phase === "vanguard" || record.phase === "rearguard");
  const enemyPhases = timed.filter((record) => record.phase === "enemy");
  const hazardPhases = timed.filter((record) => record.phase === "hazard");
  const byDuration = (a, b) => a.durationMs - b.durationMs || a.round - b.round;
  const sortedParty = [...partyPhases].sort(byDuration);

  const players = new Map();
  for (const record of partyPhases) {
    for (const participant of record.participants) {
      if (participant.side !== "party") continue;
      const entry = players.get(participant.id) ?? { id: participant.id, label: participant.label, phases: 0, totalMs: 0 };
      entry.label = participant.label;
      entry.phases += 1;
      entry.totalMs = nonnegativeInteger(entry.totalMs + record.durationMs);
      players.set(participant.id, entry);
    }
  }

  const sum = (list) => list.reduce((total, record) => nonnegativeInteger(total + record.durationMs), 0);
  const partyTotalMs = sum(partyPhases);
  const enemyTotalMs = sum(enemyPhases);
  const hazardTotalMs = sum(hazardPhases);
  return {
    fastest: sortedParty[0] ?? null,
    slowest: sortedParty.length > 1 ? sortedParty[sortedParty.length - 1] : null,
    players: [...players.values()].sort((a, b) => b.totalMs - a.totalMs || a.label.localeCompare(b.label)),
    partyPhaseCount: partyPhases.length,
    partyTotalMs,
    enemyPhaseCount: enemyPhases.length,
    enemyTotalMs,
    enemyAverageMs: enemyPhases.length ? Math.floor(enemyTotalMs / enemyPhases.length) : 0,
    hazardPhaseCount: hazardPhases.length,
    hazardTotalMs,
    totalMs: nonnegativeInteger(partyTotalMs + enemyTotalMs + hazardTotalMs),
  };
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>'"]/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "'": "&#039;",
    '"': "&quot;",
  })[character]);
}

function phaseLineHTML(title, record) {
  if (!record) return "";
  const who = record.participants.filter((p) => p.side === "party").map((p) => escapeHTML(p.label)).join(", ")
    || record.participants.map((p) => escapeHTML(p.label)).join(", ");
  return `<p><strong>${escapeHTML(title)}:</strong> ${escapeHTML(phaseRecordLabel(record))} — ${formatActivationDuration(record.durationMs)}<br><em>${who}</em></p>`;
}

export function phaseTimingSummaryHTML(records, options = {}) {
  const summary = buildPhaseTimingSummary(records, options);
  if (!summary.partyPhaseCount && !summary.enemyPhaseCount && !summary.hazardPhaseCount) {
    return `<section class="ndi-combat-timing-summary">
      <h3>${escapeHTML(tr("NDI.PhaseSummary.Title", "NelTempo — Phase Timing"))}</h3>
      <p>${escapeHTML(tr("NDI.PhaseSummary.None", "No phase timing was recorded."))}</p>
    </section>`;
  }
  const playerRows = summary.players.length
    ? summary.players.map((player) => `<tr>
        <td>${escapeHTML(player.label)}</td>
        <td>${player.phases}</td>
        <td>${formatActivationDuration(player.totalMs)}</td>
      </tr>`).join("")
    : `<tr><td colspan="3">${escapeHTML(tr("NDI.PhaseSummary.NoParty", "No party phases were recorded."))}</td></tr>`;
  const phases = (count) => (count === 1
    ? tr("NDI.PhaseSummary.OnePhase", "{count} phase", { count })
    : tr("NDI.PhaseSummary.Phases", "{count} phases", { count }));
  return `<section class="ndi-combat-timing-summary">
    <h3>${escapeHTML(tr("NDI.PhaseSummary.Title", "NelTempo — Phase Timing"))}</h3>
    ${phaseLineHTML(tr("NDI.PhaseSummary.Fastest", "Fastest party phase"), summary.fastest)}
    ${phaseLineHTML(tr("NDI.PhaseSummary.Slowest", "Slowest party phase"), summary.slowest)}
    <table>
      <thead><tr><th>${escapeHTML(tr("NDI.PhaseSummary.Player", "Player"))}</th><th title="${escapeHTML(tr("NDI.PhaseSummary.PhasesHint", "Party phases taken part in"))}">${escapeHTML(tr("NDI.PhaseSummary.PhasesColumn", "Phases"))}</th><th title="${escapeHTML(tr("NDI.PhaseSummary.TimeHint", "Total time of the party phases they were in"))}">${escapeHTML(tr("NDI.PhaseSummary.Time", "Time"))}</th></tr></thead>
      <tbody>${playerRows}</tbody>
    </table>
    <p><strong>${escapeHTML(tr("NDI.PhaseSummary.PartyTotal", "Party total"))}:</strong> ${escapeHTML(tr("NDI.PhaseSummary.Across", "{time} across {phases}", { time: formatActivationDuration(summary.partyTotalMs), phases: phases(summary.partyPhaseCount) }))}</p>
    <p><strong>${escapeHTML(tr("NDI.PhaseSummary.EnemyTotal", "Enemy phase total"))}:</strong> ${escapeHTML(tr("NDI.PhaseSummary.Across", "{time} across {phases}", { time: formatActivationDuration(summary.enemyTotalMs), phases: phases(summary.enemyPhaseCount) }))}${summary.enemyPhaseCount ? ` (${escapeHTML(tr("NDI.PhaseSummary.Average", "average {time}", { time: formatActivationDuration(summary.enemyAverageMs) }))})` : ""}</p>
    ${summary.hazardPhaseCount ? `<p><strong>${escapeHTML(tr("NDI.PhaseSummary.HazardTotal", "Hazard phase total"))}:</strong> ${escapeHTML(tr("NDI.PhaseSummary.Across", "{time} across {phases}", { time: formatActivationDuration(summary.hazardTotalMs), phases: phases(summary.hazardPhaseCount) }))}</p>` : ""}
    <p><strong>${escapeHTML(tr("NDI.PhaseSummary.CombatTotal", "Combat total"))}:</strong> ${formatActivationDuration(summary.totalMs)}</p>
  </section>`;
}
