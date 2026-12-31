"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import {
  getPerformanceSummary,
  getHistoryMigrationStatus,
  getAllSessions,
  clearPerformanceHistory,
  type PerformanceSummary,
  type PracticeSession,
} from "@/lib/performance-history";

export default function PerformanceTracker() {
  const [summary, setSummary] = useState<PerformanceSummary | null>(null);
  const [sessions, setSessions] = useState<PracticeSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [showConfirmClear, setShowConfirmClear] = useState(false);

  const [loadError, setLoadError] = useState(false);
  const [legacyRetained, setLegacyRetained] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getPerformanceSummary(), getAllSessions(), getHistoryMigrationStatus()])
      .then(([s, sess, migration]) => {
        if (!cancelled) {
          setSummary(s);
          setSessions(sess);
          setLegacyRetained(migration.legacyRetained);
        }
      })
      .catch(() => { if (!cancelled) setLoadError(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [reload]);

  const retryLoad = () => { setLoading(true); setLoadError(false); setReload((n) => n + 1); };

  const handleClearHistory = async () => {
    try {
      await clearPerformanceHistory();
      setShowConfirmClear(false);
      retryLoad();
    } catch { setLoadError(true); }
  };
  const migrationNotice = legacyRetained ? (
    <p role="status" className="rounded-lg border border-amber-500/40 p-4 text-sm text-amber-200">
      Original unencrypted history is retained for recovery. Active progress is encrypted; clearing it does not erase the retained original. Cleanup requires separate approval.
    </p>
  ) : null;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="w-8 h-8 border-4 border-amber-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (loadError) {
    return <div role="alert" className="p-6 text-center space-y-4">
      <p>Unable to verify encrypted history. No original history has been deleted. Restore access to local storage and try again.</p>
      <button onClick={retryLoad} className="px-4 py-2 rounded-lg bg-amber-600">Retry</button>
    </div>;
  }

  if (!summary || summary.totalSessions === 0) {
    return (
      <div className="lodge-journal">
        {migrationNotice}
        <h2>No Practice History Yet</h2>
        <p>Finish a practice or rehearsal session to see your first results here.</p>
        <Link
          href="/practice"
          className="inline-block mt-6 px-6 py-3 bg-amber-600 hover:bg-amber-500 text-white rounded-lg font-medium transition-colors"
        >
          Start Practicing
        </Link>
      </div>
    );
  }

  const trendIcon = summary.recentTrend === "improving" ? "↗" : summary.recentTrend === "declining" ? "↘" : "→";
  const trendColor = summary.recentTrend === "improving" ? "text-green-400" : summary.recentTrend === "declining" ? "text-red-400" : "text-zinc-400";

  return (
    <div className="space-y-6">
      {migrationNotice}
      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-zinc-900 rounded-xl border border-zinc-800 p-4 text-center">
          <p className="text-3xl font-bold text-amber-400">{summary.averageAccuracy}%</p>
          <p className="text-xs text-zinc-500 mt-1">Average Accuracy</p>
        </div>
        <div className="bg-zinc-900 rounded-xl border border-zinc-800 p-4 text-center">
          <p className="text-3xl font-bold text-zinc-200">{summary.totalSessions}</p>
          <p className="text-xs text-zinc-500 mt-1">Sessions</p>
        </div>
        <div className="bg-zinc-900 rounded-xl border border-zinc-800 p-4 text-center">
          <p className={`text-3xl font-bold ${trendColor}`}>{trendIcon}</p>
          <p className="text-xs text-zinc-500 mt-1">
            {summary.recentTrend === "improving" ? "Improving" : summary.recentTrend === "declining" ? "Needs Work" : "Steady"}
          </p>
        </div>
        <div className="bg-zinc-900 rounded-xl border border-zinc-800 p-4 text-center">
          <p className="text-3xl font-bold text-green-400">{summary.currentStreak}</p>
          <p className="text-xs text-zinc-500 mt-1">
            Streak {summary.longestStreak > summary.currentStreak && (
              <span className="text-zinc-600">(best: {summary.longestStreak})</span>
            )}
          </p>
        </div>
      </div>

      {/* Accuracy Sparkline (last 20 sessions) */}
      {sessions.length >= 2 && (
        <div className="bg-zinc-900 rounded-xl border border-zinc-800 p-6">
          <h3 className="text-sm font-medium text-zinc-400 uppercase tracking-wide mb-4">
            Accuracy Over Time
          </h3>
          <div className="flex items-end gap-1 h-24">
            {sessions
              .slice(0, 20)
              .reverse()
              .map((session, i) => {
                const height = Math.max(4, (session.overallAccuracy / 100) * 96);
                const color =
                  session.overallAccuracy >= 90 ? "bg-green-500" :
                  session.overallAccuracy >= 70 ? "bg-amber-500" :
                  session.overallAccuracy >= 50 ? "bg-orange-500" : "bg-red-500";
                return (
                  <div
                    key={session.id}
                    className="flex-1 flex flex-col items-center gap-1"
                    title={`${session.overallAccuracy}% — ${new Date(session.startedAt).toLocaleDateString()}`}
                  >
                    <div
                      className={`w-full rounded-sm ${color} transition-all`}
                      style={{ height: `${height}px` }}
                    />
                    {i === 0 || i === Math.min(sessions.length - 1, 19) ? (
                      <span className="text-[9px] text-zinc-600">
                        {new Date(sessions.slice(0, 20).reverse()[i]!.startedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                      </span>
                    ) : null}
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {/* Trouble Spots */}
      {summary.persistentTroubleSpots.length > 0 && (
        <div className="bg-zinc-900 rounded-xl border border-zinc-800 p-6">
          <h3 className="text-sm font-medium text-zinc-400 uppercase tracking-wide mb-3">
            Persistent Trouble Spots
          </h3>
          <p className="text-xs text-zinc-600 mb-3">
            Words you consistently miss across sessions
          </p>
          <div className="flex flex-wrap gap-2">
            {summary.persistentTroubleSpots.map((word) => (
              <span
                key={word}
                className="px-3 py-1 bg-red-900/30 text-red-300 border border-red-800/50 rounded-full text-sm"
              >
                {word}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Weakest / Strongest Sections */}
      <div className="grid md:grid-cols-2 gap-4">
        {summary.weakestSections.length > 0 && (
          <div className="bg-zinc-900 rounded-xl border border-zinc-800 p-6">
            <h3 className="text-sm font-medium text-red-400 uppercase tracking-wide mb-3">
              Needs Practice
            </h3>
            <div className="space-y-3">
              {summary.weakestSections.map((s) => (
                <div key={JSON.stringify([s.documentId, s.degree, s.sectionName])} className="flex items-center justify-between">
                  <div>
                    <p className="text-zinc-200 text-sm font-medium">{s.sectionName}</p>
                    <p className="text-xs text-zinc-600">{s.degree} &middot; {s.attempts} attempts</p>
                  </div>
                  <span className={`text-lg font-bold ${
                    s.averageAccuracy >= 70 ? "text-amber-400" :
                    s.averageAccuracy >= 50 ? "text-orange-400" : "text-red-400"
                  }`}>
                    {s.averageAccuracy}%
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
        {summary.strongestSections.length > 0 && (
          <div className="bg-zinc-900 rounded-xl border border-zinc-800 p-6">
            <h3 className="text-sm font-medium text-green-400 uppercase tracking-wide mb-3">
              Your Best Work
            </h3>
            <div className="space-y-3">
              {summary.strongestSections.map((s) => (
                <div key={JSON.stringify([s.documentId, s.degree, s.sectionName])} className="flex items-center justify-between">
                  <div>
                    <p className="text-zinc-200 text-sm font-medium">{s.sectionName}</p>
                    <p className="text-xs text-zinc-600">{s.degree} &middot; {s.attempts} attempts</p>
                  </div>
                  <span className="text-lg font-bold text-green-400">{s.averageAccuracy}%</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Recent Sessions */}
      <div className="bg-zinc-900 rounded-xl border border-zinc-800 p-6">
        <h3 className="text-sm font-medium text-zinc-400 uppercase tracking-wide mb-3">
          Recent Sessions
        </h3>
        <div className="space-y-2">
          {sessions.slice(0, 10).map((session) => (
            <div
              key={session.id}
              className="flex items-center gap-3 px-4 py-3 bg-zinc-800/50 rounded-lg"
            >
              <span className={`text-lg font-bold w-12 text-right ${
                session.overallAccuracy >= 90 ? "text-green-400" :
                session.overallAccuracy >= 70 ? "text-amber-400" :
                session.overallAccuracy >= 50 ? "text-orange-400" : "text-red-400"
              }`}>
                {session.overallAccuracy}%
              </span>
              <span className="text-zinc-600">|</span>
              <div className="flex-1 min-w-0">
                <p className="text-zinc-300 text-sm truncate">
                  {session.sectionName || session.documentTitle}
                </p>
                <p className="text-xs text-zinc-600">
                  {session.mode === "rehearsal" ? `Rehearsal as ${session.role}` : "Solo Practice"}
                  {" "}&middot;{" "}
                  {session.linesAttempted} lines
                  {" "}&middot;{" "}
                  {new Date(session.startedAt).toLocaleDateString()}
                </p>
              </div>
              {session.linesNailed > 0 && (
                <span className="text-xs text-green-500 flex-shrink-0">
                  {session.linesNailed} nailed
                </span>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Clear History */}
      <div className="flex justify-end">
        {showConfirmClear ? (
          <div className="flex items-center gap-2">
            <span className="text-xs text-zinc-500">Clear active history? Retained originals will remain.</span>
            <button
              onClick={handleClearHistory}
              className="px-3 py-1 bg-red-600 hover:bg-red-500 text-white text-xs rounded transition-colors"
            >
              Yes, Clear Active History
            </button>
            <button
              onClick={() => setShowConfirmClear(false)}
              className="px-3 py-1 bg-zinc-700 hover:bg-zinc-600 text-zinc-300 text-xs rounded transition-colors"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            onClick={() => setShowConfirmClear(true)}
            className="text-xs text-zinc-600 hover:text-zinc-400 transition-colors"
          >
            Clear History
          </button>
        )}
      </div>
    </div>
  );
}
