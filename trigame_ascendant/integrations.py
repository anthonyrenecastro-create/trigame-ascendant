"""Optional Axiom Zeta technology adapter interfaces.

BRMO Flash/Secure, pVRAM, HRM, EVIE, A.X.I.S. and IFT are registered
adapter slots only. No implementation is fabricated: until a real
implementation is registered, status() reports unavailable and invoke()
raises IntegrationUnavailable. Any future integration must be benchmarked
against the conventional alternative before improvement claims are made.
"""
from __future__ import annotations

from dataclasses import dataclass


class IntegrationUnavailable(RuntimeError):
    pass


@dataclass(frozen=True)
class AdapterStatus:
    name: str
    purpose: str
    available: bool
    implementation: str | None = None


class Adapter:
    def __init__(self, name: str, purpose: str):
        self.name = name
        self.purpose = purpose
        self._implementation = None
        self._implementation_name: str | None = None

    def register(self, implementation, name: str | None = None):
        """Register a real implementation callable(operation, *args, **kw)."""
        self._implementation = implementation
        self._implementation_name = name or getattr(
            implementation, "__name__", type(implementation).__name__)
        return self

    def unregister(self):
        self._implementation = None
        self._implementation_name = None

    def status(self) -> AdapterStatus:
        return AdapterStatus(self.name, self.purpose,
                             self._implementation is not None,
                             self._implementation_name)

    def invoke(self, operation: str, *args, **kwargs):
        if self._implementation is None:
            raise IntegrationUnavailable(
                f"adapter {self.name!r} has no registered implementation; "
                f"operation {operation!r} is unavailable (interface only)")
        return self._implementation(operation, *args, **kwargs)


ADAPTERS: dict[str, Adapter] = {
    "brmo_flash": Adapter("brmo_flash", "BRMO Flash asset compression"),
    "brmo_secure": Adapter("brmo_secure", "BRMO Secure authenticated asset protection"),
    "pvram": Adapter("pvram", "pVRAM memory optimization experiments"),
    "hrm": Adapter("hrm", "HRM procedural geometry"),
    "evie": Adapter("evie", "EVIE autonomous character intelligence"),
    "axis": Adapter("axis", "A.X.I.S. agent orchestration"),
    "ift": Adapter("ift", "IFT experimental field visualization"),
}


def adapter_statuses() -> list[AdapterStatus]:
    return [adapter.status() for adapter in ADAPTERS.values()]
