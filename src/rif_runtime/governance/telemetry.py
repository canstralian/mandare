from collections import deque
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from ..schemas import Decision, PolicyDecision


@dataclass
class TelemetryStore:
    """Recent decisions, in memory, bounded to ``max_events``.

    Denials are also kept in their own bounded queue. Counting them from
    ``events`` let allowed traffic evict them, so a caller could stay under the
    auto-lock threshold by mixing denied requests with enough allowed ones.
    """

    max_events: int = 1000
    events: deque[PolicyDecision] = field(default_factory=deque)
    denials: deque[PolicyDecision] = field(default_factory=deque)

    def record(self, decision: PolicyDecision) -> None:
        self.events.append(decision)
        while len(self.events) > self.max_events:
            self.events.popleft()
        if decision.decision == Decision.deny:
            self.denials.append(decision)
            while len(self.denials) > self.max_events:
                self.denials.popleft()

    def recent(self, minutes: int = 60) -> list[PolicyDecision]:
        cutoff = datetime.now(UTC) - timedelta(minutes=minutes)
        return [e for e in self.events if e.timestamp >= cutoff]

    def denial_count(self, minutes: int = 60) -> int:
        cutoff = datetime.now(UTC) - timedelta(minutes=minutes)
        return sum(1 for e in self.denials if e.timestamp >= cutoff)
