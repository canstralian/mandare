from ..schemas import PolicyDecision, Posture
from .posture import PostureManager
from .telemetry import TelemetryStore


class ReflexiveLoop:
    def __init__(self) -> None:
        self.telemetry = TelemetryStore()
        # Decisions that may still raise posture. Separate from ``telemetry``
        # so acknowledging denials never removes them from reporting or drift.
        self._escalation_window = TelemetryStore()
        self.posture_manager = PostureManager()

    def observe(self, decision: PolicyDecision, current_posture: Posture) -> Posture:
        self.telemetry.record(decision)
        self._escalation_window.record(decision)
        denials = self._escalation_window.denial_count(minutes=60)
        return self.posture_manager.next_posture(current_posture, denials)

    def acknowledge_denials(self) -> None:
        """Stop counting denials observed so far toward escalation.

        Called when an operator relaxes posture. A fresh window rather than a
        cutoff timestamp: a clock stepping backwards would make a cutoff ignore
        new denials, which fails open.
        """
        self._escalation_window = TelemetryStore()
