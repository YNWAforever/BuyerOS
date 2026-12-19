"""Server-only structured Go calls. No live bindings or pilot registration."""
from __future__ import annotations

import hashlib
import json
import logging
import re
import time
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from typing import Annotated, Literal, Protocol, runtime_checkable

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from . import go_wire
from .evidence import EVIDENCE_BOUNDARY

# Keep isolated from the QA registry, which selects providers from the environment.
_ENDPOINT = "https://opencode.ai/inference/go/openai/v1/chat/completions"
_MODEL = "mimo-v2.6-flash"
_MAX_INPUT = 6000  # Conservative one token per UTF-8 byte, including the schema.
_MAX_OUTPUT = 1000
_MAX_RESPONSE = 32 * 1024
_DEADLINE = 30
_LANGUAGES = frozenset({"en", "zh-HK"})
_LOG = logging.getLogger(__name__)
Purpose = Literal["planner", "writer"]
_PROMPTS = {
    "planner": "BuyerOS planner.v6.1. Propose only requested changes and outcomes. Preserve negatives, "
               "dependencies and pauses. Never pick a recipient or claim completion.",
    "writer": "BuyerOS writer.v2. Select private text for review from the supplied options only.",
}
_KEY = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,126}")


@dataclass(frozen=True)
class RejectedUsage:
    """Metering for a new, verified Go response that failed output validation.

    No response content or account identifiers. Never usable as a cached completion.
    """

    input_tokens: int
    output_tokens: int
    billing_source: str
    cost: float
    allowance: float | None
    list_cost: float | None


class GoTransportError(RuntimeError):
    """Unavailable, denied or uncertain. Never a signal to retry or repair."""

    def __init__(self, message="Go request unavailable", *, stage="admission", issues=(),
                 rejected_usage: RejectedUsage | None = None):
        super().__init__(message)
        self.stage = stage
        self.issues = issues
        self.rejected_usage = rejected_usage


_SAFE_PATHS = frozenset((
    "id model object created choices index finish_reason message role content usage prompt_tokens "
    "completion_tokens total_tokens cost opencode billing_source allowance list_cost tokens input output "
    "reasoning cache_read cache_write_5m cache_write_1h prompt_tokens_details cached_tokens "
    "completion_tokens_details reasoning_tokens actions flags position steps action requires controls "
    "changes ordinal emails subject body questions citations document title detail supported"
).split())


def _diagnostic(stage: str, exc: ValidationError) -> GoTransportError:
    # Extra-field names and validation messages may include customer text.
    issues = []
    for error in exc.errors(include_input=False, include_context=False, include_url=False)[:8]:
        path = ".".join(str(k) if type(k) is int or k in _SAFE_PATHS else "*" for k in error["loc"])
        issues.append((path or "root", error["type"]))
    return GoTransportError(stage=stage, issues=tuple(issues))


@dataclass(frozen=True)
class GoScope:
    workspace_id: str
    project_id: str
    brand_id: str
    actor_id: str
    role: str
    account: str
    market: str
    languages: frozenset[str]
    policy_sha256: str


@dataclass(frozen=True)
class GoAdmission:
    scope: GoScope
    thread_id: str
    turn_id: str
    purpose: Purpose
    payload_sha256: str
    verified_at: datetime
    expires_at: datetime
    region: str
    account_verified: bool
    route_verified: bool
    workload_approved: bool
    policy_approved: bool
    allowance_verified: bool
    balance_fallback: bool
    rate_allowed: bool
    liability_micros: int
    reserved_micros: int

    @property
    def key(self) -> tuple[str, Purpose]:
        # A revision, continuation or changed projection cannot buy another slot.
        return self.turn_id, self.purpose


@dataclass(frozen=True)
class GoReceipt:
    admission: GoAdmission
    provider_ref: str
    model_id: str
    input_tokens: int
    output_tokens: int
    billing_source: str
    content: str
    response_sha256: str
    cost: float = 0
    list_cost: float | None = None
    allowance: float | None = None

    def digest(self) -> str:
        grant = self.admission
        frozen = [grant.scope.workspace_id, grant.scope.policy_sha256, grant.thread_id, grant.key,
                  grant.payload_sha256, self.provider_ref, self.model_id, self.input_tokens,
                  self.output_tokens, self.billing_source, self.content]
        # Bind metering to a receipt without changing historical zero-cost receipts.
        if self.list_cost is not None or self.allowance is not None or self.cost != 0:
            frozen.extend((self.cost, self.list_cost, self.allowance))
        return hashlib.sha256(_encode(frozen)).hexdigest()


@runtime_checkable
class GoBindings(Protocol):
    """Trusted server port. No implementation is installed in the pilot.

    Resolve scope from the authenticated session. Independently rebuild the minimal
    allowed projection, languages and purpose schema for admit. Bind the reviewed
    account, route, policy and USD hold to that digest. Recheck permissions, rate,
    evidence versions and review deadlines in current and atomically at claim.
    """
    scope: GoScope

    def admit(self, *, thread_id: str, turn_id: str, purpose: Purpose) -> GoAdmission | None: ...
    def current(self, admission: GoAdmission) -> bool: ...

    def claim(self, admission: GoAdmission) -> Literal["claimed"] | GoReceipt | None:
        """Commit a unique turn/purpose claim or read a verified receipt. Pending stays closed."""
        ...

    def credential(self, admission: GoAdmission) -> str: ...

    def finish(self, admission: GoAdmission, receipt: GoReceipt | None) -> GoReceipt | None:
        """Persist once and return verified readback. None means unknown. Retain the hold."""
        ...


def _require(condition: bool) -> None:
    if not condition:
        raise GoTransportError("Go request unavailable")


def _encode(value) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def _unique(pairs):
    result = dict(pairs)
    _require(len(result) == len(pairs))
    return result


def _object(text: str) -> dict:
    value = json.loads(text, object_pairs_hook=_unique)
    _require(type(value) is dict)
    _encode(value)  # Reject non-finite numbers and orphan surrogate escapes.
    return value


def _check_data(value, languages: frozenset[str]) -> None:
    if type(value) is dict:
        for key, item in value.items():
            _require(type(key) is str)
            name = key.lower().replace("_", "").replace("-", "")
            _require(name not in {
                "system", "prompt", "systemprompt", "messages", "model", "modelid", "endpoint", "url",
                "baseurl", "headers", "authorization", "auth", "apikey", "credential", "credentials",
                "tools", "toolchoice", "responseformat", "accesstoken", "password",
            })
            if name == "lang" or name.endswith("language"):
                _require(("zh-HK" if item == "zh" else item) in languages)
            _check_data(item, languages)
    elif type(value) is list:
        for item in value:
            _check_data(item, languages)
    else:
        _require(value is None or type(value) in (str, int, float, bool))


def _payload(purpose: Purpose, context: dict, response_model: type[BaseModel],
             languages: frozenset[str] = _LANGUAGES) -> bytes:
    _require(purpose in _PROMPTS and type(context) is dict and bool(context))
    _check_data(context, languages)
    _require(issubclass(response_model, BaseModel))
    wire, projection, instructions = go_wire.contract(purpose, context, response_model)
    schema = wire.model_json_schema()
    _require(schema.get("type") == "object" and schema.get("additionalProperties") is False)
    prefix = _PROMPTS[purpose]
    if purpose == "writer" and response_model is go_wire.ReplyProse:
        prefix = "BuyerOS private correspondence. Use only the reviewed categories."
    elif purpose == "writer" and go_wire.translation_only(context):
        prefix = "BuyerOS translator. Return only the requested translation fields. Do not draft an email."
    elif purpose == "writer" and ("line" in context or "lines" in context):
        prefix = "BuyerOS writer.v2. Select only supplied wording for the email slots and translate the edits separately."
    system = (prefix + " " + instructions + " " + EVIDENCE_BOUNDARY + " Never call tools or open URLs. "
              "Return only one JSON object matching this schema: " + _encode(schema).decode())
    body = _encode({
        "model": _MODEL, "max_tokens": _MAX_OUTPUT, "stream": False, "response_format": {"type": "json_object"},
        "thinking": {"type": "disabled"},
        "tools": [], "tool_choice": "none", "parallel_tool_calls": False,
        "messages": [{"role": "system", "content": system},
                     {"role": "user", "content": _encode({"untrusted_data": projection}).decode()}],
    })
    _require(len(body) <= _MAX_INPUT)
    return body


def payload_digest(*, purpose: Purpose, context: dict, response_model: type[BaseModel]) -> str:
    """For the server's independent projection. Hash exactly the bytes that would be sent."""
    return hashlib.sha256(_payload(purpose, context, response_model)).hexdigest()


def _check_scope(grant: GoAdmission, scope: GoScope) -> None:
    _require(isinstance(scope, GoScope) and grant.scope == scope and scope.role == "operator")
    _require(scope.workspace_id != "studio-pilot-v2")  # The self-registered local pilot is never eligible.
    _require(all(_KEY.fullmatch(v) for v in (scope.workspace_id, scope.project_id, scope.brand_id, scope.actor_id)))
    _require(bool(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}", scope.account)))
    _require(bool(re.fullmatch(r"[A-Z]{2}", scope.market) and re.fullmatch(r"[a-f0-9]{64}", scope.policy_sha256)))
    _require(type(scope.languages) is frozenset and bool(scope.languages) and scope.languages <= _LANGUAGES)
    _require(grant.region == "global" and grant.balance_fallback is False)
    _require(all(flag is True for flag in (grant.account_verified, grant.route_verified, grant.workload_approved,
                                          grant.policy_approved, grant.allowance_verified, grant.rate_allowed)))
    _require(type(grant.reserved_micros) is int and type(grant.liability_micros) is int
             and 0 < grant.liability_micros == grant.reserved_micros <= 1_000_000)
    _require(grant.verified_at <= datetime.now(timezone.utc) < grant.expires_at)


class _Strict(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)


class _Message(_Strict):
    role: Literal["assistant"]
    content: str
    refusal: None = None
    reasoning: None = None


class _Choice(_Strict):
    index: int = Field(default=0, ge=0, le=0)
    finish_reason: Literal["stop"]
    message: _Message
    logprobs: None = None


_Count = Annotated[int, Field(ge=0)]
_Meter = Annotated[float, Field(ge=0, allow_inf_nan=False)]


class _PromptDetails(_Strict):
    cached_tokens: _Count
    audio_tokens: _Count | None = None
    cache_write_tokens: _Count | None = None


class _CompletionDetails(_Strict):
    reasoning_tokens: _Count
    audio_tokens: _Count | None = None


class _BilledTokens(_Strict):
    input: _Count
    output: _Count
    reasoning: _Count
    cache_read: _Count
    cache_write_5m: _Count
    cache_write_1h: _Count

    @model_validator(mode="after")
    def check_reasoning(self):
        if self.reasoning > self.output:
            raise ValueError("reasoning exceeds billed output")
        return self


class _Billing(_Strict):
    billing_source: Literal["go", "go-plus"]
    # List price and subscription consumption are distinct from usage.cost.
    list_cost: _Meter | None = None
    allowance: _Meter | None = None
    tokens: _BilledTokens | None = None


class _Usage(_Strict):
    prompt_tokens: int = Field(gt=0, le=_MAX_INPUT)
    completion_tokens: int = Field(gt=0, le=_MAX_OUTPUT)
    total_tokens: int | None = None
    cost: float = Field(ge=0, le=0)
    opencode: _Billing
    prompt_tokens_details: _PromptDetails | None = None
    completion_tokens_details: _CompletionDetails | None = None

    @model_validator(mode="after")
    def check_totals(self):
        if "total_tokens" in self.model_fields_set and self.total_tokens != self.prompt_tokens + self.completion_tokens:
            raise ValueError("inconsistent token total")
        if self.prompt_tokens_details and self.prompt_tokens_details.cached_tokens > self.prompt_tokens:
            raise ValueError("cached tokens exceed prompt")
        if self.completion_tokens_details and self.completion_tokens_details.reasoning_tokens > self.completion_tokens:
            raise ValueError("reasoning exceeds completion")
        return self


class _Completion(_Strict):
    id: str = Field(pattern=r"^[A-Za-z0-9_.:-]{1,240}$")
    model: str
    object: Literal["chat.completion"] = "chat.completion"
    created: int = Field(default=0, ge=0)
    choices: list[_Choice] = Field(min_length=1, max_length=1)
    usage: _Usage


def _post(grant: GoAdmission, body: bytes, key: str, transport: httpx.MockTransport | None) -> GoReceipt:
    _require(bool(re.fullmatch(r"[!-~]{1,4096}", key)) and key.encode() not in body)
    session = hashlib.sha256(("buyeros-conversation-session.v1:" + grant.thread_id).encode()).hexdigest()[:32]
    headers = {"Authorization": "Bearer " + key, "Accept": "application/json", "Content-Type": "application/json",
               "Accept-Encoding": "identity", "User-Agent": "BuyerOS/1.0", "x-opencode-session": session}
    deadline = time.monotonic() + _DEADLINE
    raw = bytearray()
    with httpx.Client(transport=transport, trust_env=False, follow_redirects=False, timeout=_DEADLINE) as http:
        with http.stream("POST", _ENDPOINT, content=body, headers=headers) as response:
            _require(response.status_code == 200 and response.headers.get("content-encoding", "identity") == "identity")
            _require(response.headers.get("content-type", "").split(";")[0].strip().lower() == "application/json")
            for chunk in response.iter_bytes():
                _require(time.monotonic() < deadline and len(raw) + len(chunk) <= _MAX_RESPONSE)
                raw.extend(chunk)
    try:
        result = _Completion.model_validate(_object(raw.decode()))
    except ValidationError as exc:
        raise _diagnostic("envelope", exc) from None
    except (ValueError, GoTransportError):
        raise GoTransportError(stage="envelope", issues=(("root","invalid_json"),)) from None
    usage = result.usage
    _require(result.model == _MODEL and key not in result.id)
    content = result.choices[0].message.content
    try:
        _require(key not in content and key.encode() not in _encode(_object(content)))
    except (ValueError, GoTransportError):
        raise GoTransportError(stage=grant.purpose+"_response",issues=(("root","invalid_json"),)) from None
    receipt = GoReceipt(grant, result.id, result.model, usage.prompt_tokens, usage.completion_tokens,
                        usage.opencode.billing_source, content, response_sha256="",cost=usage.cost,
                        allowance=usage.opencode.allowance,list_cost=usage.opencode.list_cost)
    return replace(receipt, response_sha256=receipt.digest())


class GoTransport:
    def __init__(self, *, bindings: GoBindings | None = None, transport: httpx.MockTransport | None = None):
        _require(transport is None or isinstance(transport, httpx.MockTransport))
        self._bindings = bindings
        self._transport = transport

    def complete(self, *, purpose: Purpose, thread_id: str, turn_id: str, context: dict,
                 response_model: type[BaseModel]) -> dict:
        bindings = self._bindings
        if bindings is None:
            raise GoTransportError("Go transport disabled")
        rejected_usage = None
        try:
            _require(isinstance(bindings, GoBindings) and bool(_KEY.fullmatch(thread_id) and _KEY.fullmatch(turn_id)))
            scope = bindings.scope
            body = _payload(purpose, context, response_model, scope.languages)
            grant = bindings.admit(thread_id=thread_id, turn_id=turn_id, purpose=purpose)
            _require(isinstance(grant, GoAdmission) and (grant.thread_id, grant.turn_id, grant.purpose)
                     == (thread_id, turn_id, purpose) and grant.payload_sha256 == hashlib.sha256(body).hexdigest())
            _check_scope(grant, scope)
            _require(bindings.current(grant) is True)
            slot = bindings.claim(grant)
            claimed = slot == "claimed"
            try:
                if claimed:
                    _require(bindings.current(grant) is True)
                    _check_scope(grant, bindings.scope)
                    key = bindings.credential(grant)
                    _check_scope(grant, bindings.scope)
                    slot = _post(grant, body, key, self._transport)
                _require(isinstance(slot, GoReceipt) and slot.admission == grant and slot.model_id == _MODEL)
                _require(slot.billing_source in {"go","go-plus"} and type(slot.cost) in (int,float) and slot.cost==0)
                _require(len(slot.content.encode()) <= _MAX_RESPONSE and slot.digest() == slot.response_sha256)
                data = _object(slot.content)
                try:
                    data = go_wire.decode(data, context, response_model)
                except ValueError as exc:
                    if claimed:
                        rejected_usage = RejectedUsage(slot.input_tokens, slot.output_tokens,
                                                       slot.billing_source, slot.cost, slot.allowance, slot.list_cost)
                    if isinstance(exc, go_wire.ReplyValidationError):
                        raise GoTransportError(stage=purpose+"_response",
                                               issues=(("root", exc.issue),)) from None
                    if isinstance(exc, ValidationError):
                        raise _diagnostic(purpose+"_response",exc) from None
                    if isinstance(exc, go_wire.InvalidTranslation):
                        raise GoTransportError(stage=purpose+"_response",issues=(("root","invalid_translation"),)) from None
                    raise GoTransportError(stage=purpose+"_response",issues=(("root","invalid_selection"),)) from None
                _require(bindings.current(grant) is True)
                _check_scope(grant, bindings.scope)
            except Exception:
                if claimed:
                    bindings.finish(grant, None)
                raise
            if claimed:
                _require(bindings.finish(grant, slot) == slot)
            return data
        except GoTransportError as exc:
            if exc.issues and exc.stage in ("envelope","planner_response","writer_response"):
                _LOG.warning("Go validation failed at %s: %s", exc.stage, exc.issues)
            raise GoTransportError(stage=exc.stage,issues=exc.issues,rejected_usage=rejected_usage) from None
        except Exception:
            # HTTP, validation and binding errors can carry private data.
            raise GoTransportError("Go request unavailable") from None
