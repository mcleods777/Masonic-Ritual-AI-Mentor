"use client";

import PerformanceTracker from "@/components/PerformanceTracker";

export default function ProgressPage() {
  return (
    <div className="lodge-room lodge-progress space-y-6">
      <header className="lodge-title">
        <span className="lodge-label">Practice journal</span>
        <h1>Progress</h1>
        <p>Review your accuracy, recent sessions and words to revisit.</p>
      </header>
      <PerformanceTracker />
    </div>
  );
}
