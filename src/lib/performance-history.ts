import {
  clearEncryptedHistory,
  getEncryptedBundles,
  getHistoryMigrationStatus,
  migratePerformanceHistory,
  saveEncryptedSession,
} from "./encrypted-history";

export interface PracticeSession { id: string; documentId: string; documentTitle: string; mode: "solo" | "rehearsal"; role: string | null; degree: string; sectionName: string | null; overallAccuracy: number; linesAttempted: number; linesNailed: number; troubleSpots: string[]; startedAt: string; duration: number; }
export interface LineScore { completed?: boolean; id: string; sessionId: string; sectionName: string; lineIndex: number; accuracy: number; wrongWords: number; missingWords: number; troubleSpots: string[]; timestamp: string; }
export interface SectionStats { documentId: string; sectionName: string; degree: string; attempts: number; bestAccuracy: number; averageAccuracy: number; lastAccuracy: number; lastPracticed: string; persistentTroubleSpots: string[]; }
export interface PerformanceSummary { totalSessions: number; totalLinesAttempted: number; averageAccuracy: number; bestAccuracy: number; currentStreak: number; longestStreak: number; recentTrend: "improving" | "steady" | "declining"; weakestSections: SectionStats[]; strongestSections: SectionStats[]; persistentTroubleSpots: string[]; lastSessionDate: string | null; }

export { getHistoryMigrationStatus };

export async function saveSession(session: PracticeSession, lineScores: LineScore[]): Promise<void> { return saveEncryptedSession(session, lineScores); }

async function bundles() { await migratePerformanceHistory(); return getEncryptedBundles(); }
export async function getAllSessions(): Promise<PracticeSession[]> { return (await bundles()).map((b) => b.session).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)); }
export async function getSessionsByDocument(documentId: string): Promise<PracticeSession[]> { return (await getAllSessions()).filter((s) => s.documentId === documentId); }
export async function getLineScoresForSession(sessionId: string): Promise<LineScore[]> { const b = (await bundles()).find((x) => x.session.id === sessionId); return [...(b?.lineScores ?? [])].sort((a, c) => a.lineIndex - c.lineIndex); }

export async function getSectionStats(): Promise<SectionStats[]> {
  const all = await bundles();
  const map = new Map<string, { scores: LineScore[]; documentId: string; degree: string; sectionName: string }>();
  for (const { session, lineScores } of all) for (const score of lineScores) {
    const key = JSON.stringify([session.documentId, session.degree, score.sectionName]);
    const entry = map.get(key) ?? { scores: [], documentId: session.documentId, degree: session.degree, sectionName: score.sectionName };
    entry.scores.push(score); map.set(key, entry);
  }
  return [...map.values()].map(({ scores, documentId, degree, sectionName }) => {
    const counts = new Map<string, number>();
    for (const score of scores) for (const word of new Set(score.troubleSpots)) counts.set(word, (counts.get(word) ?? 0) + 1);
    const persistentTroubleSpots = [...counts.entries()].filter(([, n]) => n >= Math.ceil(scores.length * .5)).sort((a, b) => b[1] - a[1]).map(([word]) => word).slice(0, 10);
    const sorted = [...scores].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
    const accuracies = scores.map((s) => s.accuracy);
    return { documentId, degree, sectionName, attempts: scores.length, bestAccuracy: Math.max(...accuracies), averageAccuracy: Math.round(accuracies.reduce((a, b) => a + b, 0) / scores.length), lastAccuracy: sorted[0]?.accuracy ?? 0, lastPracticed: sorted[0]?.timestamp ?? "", persistentTroubleSpots };
  }).sort((a, b) => a.averageAccuracy - b.averageAccuracy);
}

export async function getPerformanceSummary(): Promise<PerformanceSummary> {
  const sessions = await getAllSessions();
  if (!sessions.length) return { totalSessions: 0, totalLinesAttempted: 0, averageAccuracy: 0, bestAccuracy: 0, currentStreak: 0, longestStreak: 0, recentTrend: "steady", weakestSections: [], strongestSections: [], persistentTroubleSpots: [], lastSessionDate: null };
  const accuracies = sessions.map((s) => s.overallAccuracy);
  let currentStreak = 0; for (const s of sessions) { if (s.overallAccuracy >= 80) currentStreak++; else break; }
  let longestStreak = 0, streak = 0; for (const s of sessions) { streak = s.overallAccuracy >= 80 ? streak + 1 : 0; longestStreak = Math.max(longestStreak, streak); }
  let recentTrend: PerformanceSummary["recentTrend"] = "steady";
  if (sessions.length >= 4) { const recent = sessions.slice(0, 3).reduce((a, s) => a + s.overallAccuracy, 0) / 3; const prior = sessions.slice(3, 6).reduce((a, s) => a + s.overallAccuracy, 0) / sessions.slice(3, 6).length; if (recent - prior > 5) recentTrend = "improving"; else if (prior - recent > 5) recentTrend = "declining"; }
  const trouble = new Map<string, number>(); for (const s of sessions) for (const w of s.troubleSpots) trouble.set(w, (trouble.get(w) ?? 0) + 1);
  const sectionStats = await getSectionStats();
  return { totalSessions: sessions.length, totalLinesAttempted: sessions.reduce((a, s) => a + s.linesAttempted, 0), averageAccuracy: Math.round(accuracies.reduce((a, b) => a + b, 0) / sessions.length), bestAccuracy: Math.max(...accuracies), currentStreak, longestStreak, recentTrend, weakestSections: sectionStats.slice(0, 3), strongestSections: sectionStats.slice(-3).reverse(), persistentTroubleSpots: [...trouble.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([w]) => w), lastSessionDate: sessions[0]?.startedAt ?? null };
}

export async function getSmartSuggestions(): Promise<string[]> {
  const s = await getPerformanceSummary();
  if (!s.totalSessions) return ["Quiz me on the Entered Apprentice obligation", "What does the Senior Warden say during opening?", "Give me a hint for the Fellow Craft lecture", "Explain the significance of the working tools"];
  const out = s.weakestSections.slice(0, 2).map((x) => `Help me drill the ${x.sectionName} — I'm averaging ${x.averageAccuracy}% there`);
  if (s.persistentTroubleSpots.length) out.push(`I keep stumbling on these words: ${s.persistentTroubleSpots.slice(0, 5).join(", ")}. Can you help me with the passages they appear in?`);
  if (s.recentTrend === "improving") out.push("I've been improving — quiz me on something harder to keep the momentum"); else if (s.recentTrend === "declining") out.push("My accuracy has been dropping — what sections should I focus on to get back on track?");
  if (s.currentStreak >= 3) out.push(`I'm on a ${s.currentStreak}-session streak — give me a challenge to keep it going`);
  if (s.strongestSections.length) out.push(`I'm solid on ${s.strongestSections[0]!.sectionName} — test me on the finer details to make it perfect`);
  const fallbacks = ["Give me an overall assessment of my progress", "What should I practice next based on my history?", "Quiz me on my weakest section", "Walk me through the parts I struggle with most"];
  while (out.length < 4) out.push(fallbacks[out.length]!); return out.slice(0, 4);
}

export async function clearPerformanceHistory(): Promise<void> { return clearEncryptedHistory(); }
