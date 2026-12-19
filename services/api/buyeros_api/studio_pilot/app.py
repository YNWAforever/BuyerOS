"""Standalone development server, deliberately absent from the deployed API."""
from contextlib import asynccontextmanager
from datetime import date, datetime, time as dt_time, timedelta, timezone
from hashlib import sha256
import os
import logging
import re
import secrets
import threading
from typing import Literal
from urllib.parse import urlencode, urlsplit
import uuid


logger = logging.getLogger("buyeros.studio")

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from pydantic import Field

from .domain import access_version, read_view, require, validate_change
from .documents import DocumentError, MAX_BYTES, approved_knowledge_documents, extract_file, extract_url, retrieve, selected_documents
from .deployment import database_mode
from .identity import install_identity, require_actor
from .administration import install_administration, validate_workspace_snapshot
from .brand_kits import install_brand_kits
from .mail import MailConfig, MailService
from .oidc import OidcProvider, config_from_env, install_hosted_auth
from .onboarding import install_onboarding
from .insights import brand_insights
from .assistant import AssistantRequest, run_turn
from .ai_registry import MODELS, allowed_model
from .live import BRAND, LiveTrial
from .mailbox import GmailMailbox, MailboxConfig, MailboxError
from .records import ROOT, WORKSPACE, may_write, private_project, projects_for, require_member
from .samples import is_sample_buyer
from .schema import BrandDocument, Key, Strict
from .store import Store
from .worker import run_worker


class Save(Strict):
    actorId: Key
    expected: int = Field(ge=0)
    operation: Key
    archive: dict


class Turn(AssistantRequest):
    actorId: str


class MailboxSync(Strict):
    brandId: Key


class MailboxThread(MailboxSync):
    itemId: Key


class MailboxStart(Strict):
    threadId: Key | None = None


class WorkspaceCreate(Strict):
    name: str = Field(min_length=2, max_length=80)


class WorkspaceSwitch(Strict):
    workspaceId: str | None = Field(default=None, max_length=36)


class MemberUpdate(Strict):
    role: Literal["owner", "editor", "viewer"]
    active: bool
    version: int = Field(ge=1)


class OwnershipTransfer(Strict):
    workspaceId: str = Field(min_length=36, max_length=36)
    actorId: str = Field(min_length=36, max_length=36)
    version: int = Field(ge=1)


class InvitationCreate(Strict):
    email: str | None = Field(default=None, min_length=3, max_length=320)
    alias: str | None = Field(default=None, min_length=3, max_length=32)
    role: Literal["editor", "viewer"]


class InvitationAccept(Strict):
    token: str = Field(min_length=16, max_length=160)


class CollaborationUpdate(Strict):
    assignedActorId: str | None = Field(default=None, max_length=36)
    reviewState: Literal["draft", "in_review", "approved", "changes_requested"]
    version: int = Field(ge=0)
    subjectHash: str | None = Field(default=None, pattern="^[a-f0-9]{64}$")


class ClaimAck(Strict):
    version: int = Field(ge=0)
    subjectHash: str = Field(pattern="^[a-f0-9]{64}$")
    ruleVersion: str = Field(min_length=1, max_length=80)
    issueIds: list[str] = Field(max_length=24)
    reason: str = Field(min_length=3, max_length=500)


class DraftHandoff(Strict):
    version: int = Field(ge=0)
    subjectHash: str = Field(pattern="^[a-f0-9]{64}$")


class ReviewAnchor(Strict):
    field: Literal["subject", "body", "passage"]
    text: str = Field(min_length=1, max_length=8000)
    docId: Key | None = None
    docVersion: int | None = Field(default=None, ge=1)
    chunkId: Key | None = None


class CommentCreate(Strict):
    body: str = Field(min_length=1, max_length=2000)
    subjectHash: str | None = Field(default=None, pattern="^[a-f0-9]{64}$")
    anchor: ReviewAnchor | None = None
    suggestion: str | None = Field(default=None, min_length=1, max_length=8000)


class CommentResolve(Strict):
    resolved: bool


class NotificationsRead(Strict):
    ids: list[Key] = Field(default_factory=list, max_length=100)


class PilotFeedbackCreate(Strict):
    task: Literal["setup", "review", "knowledge", "operations", "handoff", "overall"]
    confidence: int = Field(ge=1, le=5)
    friction: str | None = Field(default=None, max_length=1000)
    threadId: Key | None = None


class Disconnect(Strict):
    revokeProject: bool = False


class DocumentUrl(Strict):
    brandId: Key
    url: str = Field(min_length=1, max_length=500)


class DocumentReplaceUrl(DocumentUrl):
    documentId: Key


class DocumentSearch(Strict):
    brandId: Key
    query: str = Field(min_length=1, max_length=500)
    docIds: list[Key] = Field(default_factory=list, max_length=20)


def pilot_origin(port, hosted_config, mail_config, store, worker_store):
    public = urlsplit(mail_config.public_url)
    if port != 55227 and any(service._params["dbname"].startswith("buyeros_test_studio_pilot_cohort_")
                             for service in (store, worker_store)):
        raise ValueError("Human pilot data is restricted to the isolated cohort service")
    if port == 55227:
        database = store._params["dbname"]
        if (not re.fullmatch(r"buyeros_test_studio_pilot_cohort_[a-z0-9]{4,12}", database)
                or worker_store._params["dbname"] != database or database_mode() == "managed"
                or hosted_config or public.scheme != "http" or mail_config.mode != "capture"
                or os.environ.get("BUYEROS_GMAIL_OFFLINE") != "1"
                or any(os.environ.get(key) not in (None, "", "0") for key in
                       ("STUDIO_PILOT_GO", "STUDIO_PILOT_LEGACY_SAMPLE"))):
            raise ValueError("The human cohort requires a dedicated offline simulation database")
        return "http://127.0.0.2:55227"
    if public.scheme != "https":
        return f"http://127.0.0.1:{port}"
    if (not hosted_config or hosted_config.allow_loopback or not public.hostname or public.username is not None
            or public.path or public.fragment or public.query or public.port not in (None, 443)
            or public.hostname in {"localhost", "127.0.0.1", "::1"}
            or public.netloc != public.hostname or not re.fullmatch(r"[a-z0-9.-]+\.[a-z]{2,}", public.hostname)):
        raise ValueError("External pilot requires a single HTTPS origin and hosted sign-in")
    if (mail_config.mode != "resend" or not os.environ.get("STUDIO_PILOT_MAIL_FROM", "").strip()
            or os.environ.get("STUDIO_PILOT_WORKER") != "1"
            or any(os.environ.get(key) not in (None, "", "0") for key in
                   ("STUDIO_PILOT_GO", "STUDIO_PILOT_LEGACY_SAMPLE", "STUDIO_PILOT_OIDC_ALLOW_LOOPBACK"))):
        raise ValueError("External pilot requires transactional mail, worker and clean offline mode")
    web, worker = store._params, worker_store._params
    if database_mode() == "managed":
        valid_logins = (bool(web.get("user")) and bool(worker.get("user")) and web["user"] != worker["user"]
                        and web.get("host") == worker.get("host") and web["dbname"] == worker["dbname"]
                        and web.get("sslmode") in {"require", "verify-ca", "verify-full"})
    else:
        valid_logins = (web.get("user") == "studio_pilot_app_local" and worker.get("user") == "studio_pilot_worker_local"
                        and web["dbname"] == worker["dbname"] and web["dbname"].startswith("buyeros_test_studio_pilot_")
                        and web["port"] == "55223" and worker["port"] == "55223")
    if not valid_logins:
        raise ValueError("External pilot requires separate staging service logins and a dedicated database")
    return mail_config.public_url


def create_app():
    if os.environ.get("BUYEROS_STUDIO_PILOT")!="1":
        raise RuntimeError("The isolated Studio pilot is disabled.")
    store=Store(os.environ["STUDIO_PILOT_DSN"], role="studio_pilot_app")
    worker_store=Store(os.environ.get("STUDIO_PILOT_WORKER_DSN", os.environ["STUDIO_PILOT_DSN"]),
                       role="studio_pilot_worker")
    mail_config = MailConfig.from_env()
    mailer = MailService(mail_config)
    store.mailer = mailer
    hosted_config = config_from_env()
    oidc_provider = OidcProvider(hosted_config) if hosted_config else None
    port=int(os.environ.get("STUDIO_PILOT_PORT","55222"))
    origin = pilot_origin(port, hosted_config, mail_config, store, worker_store)
    qa_build = os.environ.get("STUDIO_PILOT_QA_BUILD") == "1"
    qa_test_port = int(os.environ.get("BUYEROS_TEST_PORT", "0") or 0)
    qa_ports = {55224, 55226, qa_test_port} if qa_test_port > 0 else {55224, 55226}
    if qa_build:
        if (port not in qa_ports or not store._params["dbname"].startswith("buyeros_test_studio_pilot_qa_")
                or mail_config.mode != "capture" or os.environ.get("STUDIO_PILOT_GO") == "1"):
            raise ValueError("QA assets require an isolated offline database")
        if port == 55226:
            origin = "http://localhost:55226"
    boundary = urlsplit(origin)
    host = boundary.netloc
    build = "studio-assistant-build"
    if qa_build:
        build = "studio-assistant-browser-build" if port == 55224 or qa_test_port == port else "studio-assistant-qa-build"
    elif port == 55227:
        build = "studio-assistant-cohort-build"
    assets=ROOT / "test-results" / build
    try:
        mailbox_config=MailboxConfig.from_env(host) if boundary.scheme == "http" else None
    except (ValueError, OSError, TypeError):
        mailbox_config=None

    def begin_mailbox_state(actor, verifier, expires_at, thread_id):
        state=secrets.token_urlsafe(32)
        with store.connect() as conn:
            row = store._load(conn, actor, lock=True)
            require(row["role"] == actor.role and row["policy"] == actor.policy, "mailbox_access")
            if thread_id:
                view = read_view(actor, row["archive"]) or {}
                require(any(thread["id"] == thread_id for room in view.get("rooms", [])
                            for thread in room["threads"]), "mailbox_thread")
            conn.execute("DELETE FROM studio_pilot.gmail_oauth_states WHERE expires_at <= clock_timestamp()")
            conn.execute("DELETE FROM studio_pilot.gmail_oauth_states WHERE actor_id=%s", (actor.id,))
            conn.execute(
                """INSERT INTO studio_pilot.gmail_oauth_states
                   (state_hash,actor_id,verifier,expires_at,session_hash,thread_id)
                   VALUES (%s,%s,%s,%s,%s,%s)""",
                (sha256(state.encode()).hexdigest(), actor.id, verifier, expires_at, actor._session_hash, thread_id))
        return state

    def consume_mailbox_state(state, binding):
        if not binding or not binding.isascii() or not secrets.compare_digest(sha256(state.encode()).hexdigest(), binding):
            raise MailboxError("mailbox_state")
        with store.connect() as conn:
            row=conn.execute(
                """DELETE FROM studio_pilot.gmail_oauth_states
                   WHERE state_hash=%s AND expires_at > clock_timestamp()
                   RETURNING actor_id::text,verifier,session_hash,thread_id""",(binding,)).fetchone()
        if row is None:
            raise MailboxError("mailbox_state")
        actor = store.actor_for_session(row["session_hash"])
        require(actor.id == row["actor_id"] and may_write(actor), "mailbox_access")
        require_member(actor)
        return actor.id, row["verifier"], row["thread_id"]

    mailbox=GmailMailbox(mailbox_config,begin_state=begin_mailbox_state,consume_state=consume_mailbox_state)

    @asynccontextmanager
    async def lifespan(app):
        if not os.environ.get("STUDIO_PILOT_WORKER_DSN"):
            store.setup()
        stop = threading.Event()
        worker = None
        if (os.environ.get("STUDIO_PILOT_WORKER") == "1"
                and os.environ.get("STUDIO_PILOT_EMBEDDED_WORKER", "1") != "0"):
            worker = threading.Thread(
                target=run_worker, args=(worker_store, stop), daemon=True, name="buyeros-document-worker",
            )
            worker.start()
        try:
            yield
        finally:
            stop.set()
            if worker is not None:
                worker.join(timeout=2)

    app=FastAPI(lifespan=lifespan,docs_url=None,redoc_url=None,openapi_url=None)
    app.state.trial = None
    app.state.mailbox = mailbox
    if os.environ.get("STUDIO_PILOT_GO") == "1" and port == 55222:
        from .go_setup import read_activation
        account = read_activation()
        if account is not None:
            app.state.trial = LiveTrial(account)

    @app.exception_handler(RequestValidationError)
    async def bad_input(request,exc):
        return JSONResponse({"detail":"invalid_request"},status_code=422)

    @app.middleware("http")
    async def local_boundary(request:Request,call_next):
        if request.headers.getlist("host") != [host] or request.scope["scheme"] != boundary.scheme:
            return JSONResponse({"detail":"unavailable"},status_code=403)
        if request.method not in {"HEAD","GET"}:
            h=request.headers
            upload=request.url.path in {
                "/api/pilot/documents/extract-file", "/api/pilot/documents/replace-file",
                "/api/pilot/documents/jobs/file",
            }
            content_ok=(h.get("content-type","").startswith("multipart/form-data") if upload
                        else h.get("content-type","").split(";")[0]=="application/json")
            if (h.getlist("origin") != [origin] or h.get("x-pilot-request")!="1"
                    or not content_ok):
                return JSONResponse({"detail":"invalid_origin"},status_code=403)
            limit=4_000_000 if request.url.path in {
                "/api/pilot/workspace", "/api/pilot/admin/import", "/api/pilot/admin/import/validate",
                "/api/pilot/brand-kit/import",
            } else (
                2_500_000 if upload else 32_000)
            size=h.get("content-length","")
            if not size.isdigit() or len(size)>8 or int(size)>limit:
                return JSONResponse({"detail":"too_large"},status_code=413)
        response=await call_next(request)
        response.headers.update({
            "X-BuyerOS-Pilot":"3", "Cache-Control":"private, no-store",
            "Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff",
            "Content-Security-Policy":"default-src 'none'; script-src 'self'; connect-src 'self'; "
                "img-src data:; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        })
        return response

    @app.middleware("http")
    async def operational_context(request: Request, call_next):
        supplied = request.headers.get("x-request-id", "")
        request_id = supplied if re.fullmatch(r"[A-Za-z0-9._-]{8,64}", supplied) else uuid.uuid4().hex
        try:
            response = await call_next(request)
        except Exception:
            logger.exception("studio_request_error request_id=%s path=%s", request_id, request.url.path)
            raise
        response.headers["X-Request-ID"] = request_id
        if response.status_code >= 500:
            logger.error("studio_request_failed request_id=%s method=%s path=%s status=%s",
                         request_id, request.method, request.url.path, response.status_code)
        return response

    @app.get("/health/live")
    def health_live():
        return {"status": "live", "service": "buyeros-studio"}

    @app.get("/health/ready")
    def health_ready():
        try:
            with store.connect() as conn:
                conn.execute("SELECT 1").fetchone()
                heartbeat = conn.execute(
                    "SELECT last_seen > clock_timestamp() - interval '150 seconds' AS healthy FROM studio_pilot.worker_heartbeat WHERE singleton"
                ).fetchone()
        except Exception:
            return JSONResponse({"status": "unavailable", "database": False}, status_code=503)
        worker_ok = bool(heartbeat and heartbeat["healthy"])
        if os.environ.get("STUDIO_PILOT_REQUIRE_WORKER_HEALTH") == "1" and not worker_ok:
            return JSONResponse({"status": "unavailable", "database": True, "worker": False}, status_code=503)
        return {"status": "ready", "database": True, "worker": worker_ok if os.environ.get("STUDIO_PILOT_REQUIRE_WORKER_HEALTH") == "1" else None}

    install_hosted_auth(app, store, oidc_provider, mail_mode=mail_config.mode)
    install_identity(app, store, mailer=mailer, hosted=oidc_provider is not None)
    install_administration(app, store, mail_config=mail_config)
    install_onboarding(app, store)
    install_brand_kits(app, store)

    @app.get("/")
    def index(request: Request):
        if "state" in request.query_params and ("code" in request.query_params or "error" in request.query_params):
            return mailbox_callback(request, request.query_params["state"], request.query_params.get("code", ""))
        return FileResponse(assets/"index.html")

    @app.get("/app.js")
    def script():
        return FileResponse(assets/"app.js",media_type="text/javascript")

    @app.get("/app.css")
    def style():
        return FileResponse(assets/"app.css",media_type="text/css")

    @app.get("/api/pilot/workspace")
    def workspace(request:Request):
        actor=require_actor(request,store)
        revision,archive=store.read(actor)
        view=read_view(actor,archive)
        projects=projects_for(actor,archive)
        if view:
            profiles={room["brand"]["id"]:room["brand"] for room in view["rooms"]}
            projects=[{**project,"brand":profiles.get(project["brand"]["id"],project["brand"])} for project in projects]
        trial = app.state.trial
        return dict(actor=dict(id=actor.id,name=actor.name,role=actor.role,
                               workspaceRole=actor.workspace_role or 'owner'),
                    workspace=actor.workspace_id or WORKSPACE,
                    workspaceId=actor.workspace_id,
                    workspaceName=actor.workspace_name or 'Personal workspace',
                    workspaces=store.workspaces_for(actor),
                    members=store.workspace_members(actor),
                    live=trial.describe(actor) if trial and not actor.workspace_id else None,
                    archive=view,revision=revision,projects=projects,
                    models=MODELS,
                    accessVersion=access_version(actor))

    @app.put("/api/pilot/workspace")
    def save(request:Request,body:Save):
        actor=require_actor(request,store)
        require(actor.id==body.actorId,"account_changed")
        require_member(actor)
        stamps = {}

        def validate(current, previous, payload):
            checked = validate_change(current, previous, payload)
            prior = {room["brand"]["id"]: room for room in (previous or {}).get("rooms", [])}
            for room in checked["rooms"]:
                brand_id = room["brand"]["id"]
                old = prior.get(brand_id, {})
                offset = len(old.get("reviewDecisions", []))
                for decision in room.get("reviewDecisions", [])[offset:]:
                    stamps[f"{brand_id}/decision/{decision['id']}"] = decision["date"]
                versions = {entry["id"]: entry["version"] for entry in old.get("knowledgeEntries", [])}
                for entry in room.get("knowledgeEntries", []):
                    if entry.get("approvedAt") and versions.get(entry["id"]) != entry["version"]:
                        stamps[f"{brand_id}/knowledge/{entry['id']}/{entry['version']}"] = entry["approvedAt"]
            return checked

        revision = store.write(actor, body.expected, body.operation, body.archive, validate)
        return {"revision": revision, **({"reviewStamps": stamps} if stamps else {})}

    def workspace_id(value):
        try:
            return str(uuid.UUID(value))
        except (TypeError, ValueError, AttributeError):
            raise HTTPException(422,"invalid_workspace") from None

    @app.get("/api/pilot/workspaces")
    def workspaces(request:Request):
        actor=require_actor(request,store)
        require_member(actor)
        return {"items":store.workspaces_for(actor)}

    @app.post("/api/pilot/workspaces")
    def workspace_create(request:Request,body:WorkspaceCreate):
        actor=require_actor(request,store)
        require_member(actor)
        return store.create_workspace(actor,body.name)

    @app.post("/api/pilot/workspaces/switch")
    def workspace_switch(request:Request,body:WorkspaceSwitch):
        actor=require_actor(request,store)
        require_member(actor)
        return store.switch_workspace(actor,None if body.workspaceId is None else workspace_id(body.workspaceId))

    @app.get("/api/pilot/workspaces/members")
    def workspace_members(request:Request):
        actor=require_actor(request,store)
        require_member(actor)
        return {"items":store.workspace_members(actor)}

    @app.patch("/api/pilot/workspaces/members/{member_id}")
    def workspace_member_update(request:Request,member_id:str,body:MemberUpdate):
        actor=require_actor(request,store)
        require_member(actor)
        return store.update_member(actor,workspace_id(member_id),body.role,body.active,body.version)

    @app.post("/api/pilot/workspaces/transfer")
    def transfer_owner(request: Request, body: OwnershipTransfer):
        actor = require_actor(request, store)
        require_member(actor)
        return store.transfer_ownership(actor, workspace_id(body.actorId), workspace_id(body.workspaceId), body.version)

    @app.post("/api/pilot/workspaces/invitations")
    def workspace_invite(request:Request,body:InvitationCreate):
        actor=require_actor(request,store)
        require_member(actor)
        return store.invite(actor,body.email,body.role,body.alias)

    @app.get("/api/pilot/workspaces/invitations")
    def workspace_invitations(request:Request):
        actor=require_actor(request,store)
        require_member(actor)
        return {"items":store.invitations(actor)}

    @app.post("/api/pilot/workspaces/invitations/{invitation_id}/revoke")
    def workspace_invitation_revoke(request:Request,invitation_id:str):
        actor=require_actor(request,store)
        require_member(actor)
        return store.revoke_invitation(actor,workspace_id(invitation_id))

    @app.post("/api/pilot/workspaces/invitations/accept")
    def workspace_invitation_accept(request:Request,body:InvitationAccept):
        actor=require_actor(request,store)
        require_member(actor)
        return store.accept_invitation(actor,body.token)

    @app.get("/api/pilot/audit")
    def audit_log(request:Request,action:str|None=Query(None,max_length=60),export:bool=Query(False),
                  actorName:str|None=Query(None,max_length=80),
                  dateFrom:str|None=Query(None,pattern=r"^\d{4}-\d{2}-\d{2}$"),
                  dateTo:str|None=Query(None,pattern=r"^\d{4}-\d{2}-\d{2}$")):
        actor=require_actor(request,store)
        require_member(actor)
        require(actor.workspace_id and actor.workspace_role == "owner","workspace_access")
        if action is not None and not re.fullmatch(r"^[a-z][a-z0-9_.]{0,50}$",action):
            raise HTTPException(422,"invalid_audit_filter")
        if actorName is not None and any(ord(char)<32 for char in actorName):
            raise HTTPException(422,"invalid_audit_filter")
        def bound(value, *, exclusive_end=False):
            if value is None or value=="":
                return None
            try:
                day=date.fromisoformat(value)
                if exclusive_end and day == date.max:
                    raise ValueError
            except ValueError:
                raise HTTPException(422, "invalid_audit_filter") from None
            moment=datetime.combine(day,dt_time.min,tzinfo=timezone.utc)
            return moment+timedelta(days=1) if exclusive_end else moment
        if dateFrom and dateTo and dateFrom > dateTo:
            raise HTTPException(422, "invalid_audit_filter")
        items = store.audit_log(actor, action=action or None, actor_name=actorName or None,
                                date_from=bound(dateFrom), date_to=bound(dateTo, exclusive_end=True),
                                limit=5001 if export else 100)
        if len(items) > 5000:
            raise HTTPException(422, "narrow_audit_filter")
        return {"items": items}

    @app.post("/api/pilot/admin/import/validate")
    def validate_snapshot(request:Request,body:dict):
        require_actor(request,store)
        require_member(require_actor(request,store))
        return validate_workspace_snapshot(body)

    @app.get("/api/pilot/jobs")
    def document_jobs(request:Request):
        actor=require_actor(request,store)
        require_member(actor)
        return {"items":store.jobs(actor)}

    @app.get("/api/pilot/jobs/{job_id}")
    def document_job(request:Request,job_id:str):
        actor=require_actor(request,store)
        require_member(actor)
        job=store.job(actor,workspace_id(job_id),include_result=True)
        require(job is not None,"job_access")
        return {"job":job}

    def thread_key(value):
        if not isinstance(value,str) or not re.fullmatch(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$",value):
            raise HTTPException(422,"invalid_thread")
        return value

    def trace_key(value):
        if not isinstance(value,str) or not re.fullmatch(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$",value):
            raise HTTPException(422,"invalid_trace_target")
        return value

    @app.get("/api/pilot/threads/{thread_id}/collaboration")
    def thread_collaboration(request:Request,thread_id:str):
        actor=require_actor(request,store)
        require_member(actor)
        return store.thread_collaboration(actor,thread_key(thread_id))

    @app.get("/api/pilot/threads/{thread_id}/approval-trace")
    def thread_approval_trace(request:Request,thread_id:str):
        actor=require_actor(request,store)
        require_member(actor)
        return store.approval_trace(actor,thread_key(thread_id))

    @app.get("/api/pilot/opportunities/{deal_id}/approval-trace")
    def opportunity_approval_trace(request:Request,deal_id:str):
        actor=require_actor(request,store)
        require_member(actor)
        return store.opportunity_approval_trace(actor,trace_key(deal_id))

    @app.patch("/api/pilot/threads/{thread_id}/collaboration")
    def thread_collaboration_update(request:Request,thread_id:str,body:CollaborationUpdate):
        actor=require_actor(request,store)
        require_member(actor)
        assignee=None if body.assignedActorId is None else workspace_id(body.assignedActorId)
        return store.update_thread_collaboration(
            actor,thread_key(thread_id),assigned_actor_id=assignee,
            review_state=body.reviewState,version=body.version,subject_hash=body.subjectHash,
        )

    @app.post("/api/pilot/threads/{thread_id}/claim-ack")
    def thread_claim_ack(request:Request,thread_id:str,body:ClaimAck):
        actor=require_actor(request,store)
        require_member(actor)
        return store.acknowledge_claim_guardrail(
            actor,thread_key(thread_id),version=body.version,subject_hash=body.subjectHash,
            rule_version=body.ruleVersion,issue_ids=body.issueIds,reason=body.reason,
        )

    @app.post("/api/pilot/threads/{thread_id}/handoff")
    def draft_handoff(request:Request,thread_id:str,body:DraftHandoff):
        actor=require_actor(request,store)
        require_member(actor)
        return store.handoff(actor,thread_key(thread_id),body.subjectHash,body.version)

    @app.post("/api/pilot/threads/{thread_id}/outreach-package")
    def outreach_package(request:Request,thread_id:str,body:DraftHandoff):
        actor=require_actor(request,store)
        require_member(actor)
        return store.outreach_package(actor,thread_key(thread_id),body.subjectHash,body.version)

    @app.post("/api/pilot/threads/{thread_id}/delivery/dry-run")
    def delivery_dry_run(request:Request,thread_id:str,body:DraftHandoff):
        actor=require_actor(request,store)
        require_member(actor)
        return store.dry_run_delivery(actor,thread_key(thread_id),body.subjectHash,body.version)

    @app.post("/api/pilot/threads/{thread_id}/comments", status_code=201)
    def thread_comment(request:Request,thread_id:str,body:CommentCreate):
        actor=require_actor(request,store)
        require_member(actor)
        return {"comment":store.add_thread_comment(actor,thread_key(thread_id),body.body,body.subjectHash,
            body.anchor.model_dump(exclude_none=True) if body.anchor else None, body.suggestion)}

    @app.patch("/api/pilot/threads/{thread_id}/comments/{comment_id}")
    def thread_comment_resolve(request:Request,thread_id:str,comment_id:str,body:CommentResolve):
        actor=require_actor(request,store)
        require_member(actor)
        return {"comment":store.resolve_thread_comment(
            actor,thread_key(thread_id),workspace_id(comment_id),body.resolved,
        )}

    @app.get("/api/pilot/notifications/preferences")
    def preferences(request: Request):
        actor = require_actor(request, store)
        require_member(actor)
        return store.notification_preferences(actor)

    @app.patch("/api/pilot/notifications/preferences")
    def update_preferences(request: Request, body: dict):
        actor = require_actor(request, store)
        require_member(actor)
        return store.update_notification_preferences(actor, body)

    @app.get("/api/pilot/notifications")
    def notifications(request:Request,unread:bool=Query(False)):
        actor=require_actor(request,store)
        require_member(actor)
        return {"items":store.notifications(actor,unread_only=unread)}

    @app.get("/api/pilot/feedback")
    def pilot_feedback(request: Request):
        actor = require_actor(request, store)
        require_member(actor)
        return {"items": store.pilot_feedback(actor)}

    @app.post("/api/pilot/feedback", status_code=201)
    def pilot_feedback_add(request: Request, body: PilotFeedbackCreate):
        actor = require_actor(request, store)
        require_member(actor)
        return {"item": store.add_pilot_feedback(actor, body.task, body.confidence, body.friction, body.threadId)}

    @app.get("/api/pilot/feedback/summary")
    def pilot_feedback_summary(request: Request):
        actor = require_actor(request, store)
        require_member(actor)
        return store.pilot_feedback_summary(actor)

    @app.post("/api/pilot/notifications/read")
    def notifications_read(request:Request,body:NotificationsRead):
        actor=require_actor(request,store)
        require_member(actor)
        ids=[workspace_id(value) for value in body.ids]
        return {"updated":store.mark_notifications_read(actor,ids or None)}

    @app.get("/api/pilot/reviews/digest")
    def review_digest(request:Request):
        actor=require_actor(request,store)
        require_member(actor)
        return store.review_digest(actor)

    @app.get("/api/pilot/review-metrics")
    def review_metrics(request:Request):
        actor=require_actor(request,store)
        require_member(actor)
        return store.review_metrics(actor)

    @app.get("/api/pilot/reviews")
    def review_queue(request:Request,mine:bool=Query(False)):
        actor=require_actor(request,store)
        require_member(actor)
        return {"items":store.review_queue(actor,assigned_to_me=mine)}

    @app.get("/api/pilot/insights/{brand_id}")
    def brand_insights_get(request:Request,brand_id:str):
        actor=require_actor(request,store)
        require_member(actor)
        _,archive=store.read(actor)
        view=read_view(actor,archive) or {}
        room=next((entry for entry in view.get("rooms",[]) if entry["brand"]["id"]==brand_id),None)
        project=next((item for item in projects_for(actor,archive) if item["brand"]["id"]==brand_id),None)
        require(room is not None or project is not None,"workspace_access")
        brand=room["brand"] if room else project["brand"]
        buyers=((sum(1 for buyer in room.get("manual",[]) if not is_sample_buyer(buyer)) if room else 0)
                +(len(project.get("buyers",[])) if project else 0))
        thread_ids=[thread["id"] for thread in (room or {}).get("threads",[])
                    if isinstance(thread,dict) and isinstance(thread.get("id"),str)]
        approvals=store.brand_approval_records(actor,brand_id,thread_ids) if room else []
        return brand_insights(room,brand,buyers,approvals=approvals)

    @app.post("/api/pilot/plan")
    def plan(request:Request,body:Turn):
        actor=require_actor(request,store)
        require(actor.id==body.actorId,"account_changed")
        trial = app.state.trial
        live = body.mode == "live"
        if live and (actor.workspace_id or not trial or body.temporary or body.brandId != BRAND):
            raise HTTPException(422, "go_disabled")
        revision,archive=store.read(actor)
        if revision!=body.revision:
            raise HTTPException(409,"conflict")
        view=read_view(actor,archive)
        room=next((r for r in (view or {}).get("rooms",[]) if r["brand"]["id"]==body.brandId),None)
        project=next((p for p in projects_for(actor,archive) if p["brand"]["id"]==body.brandId),None)
        require(room is not None or project is not None)
        project=project or private_project(room)
        if room:
            project={**project,"brand":{**room["brand"],"playbookHistory":room.get("playbookHistory",[])},
                     "playbookHistory":room.get("playbookHistory",[])}
        if live and not allowed_model((project.get("brand") or {}).get("aiModel")):
            raise HTTPException(422,"ai_policy_blocked")
        # Local context. Only approved categories may enter a reply writer request.
        if room and room["enabled"] and not body.temporary:
            project={**project,"rememberedBuyers":{note["buyerId"] for note in room.get("buyerNotes",[])},
                     "replyPreferences":{n["buyerId"]:n["topics"] for n in room.get("buyerNotes",[])},
                     "needsFirst":room["brand"].get("needsFirst",False),
                     "opportunities":room.get("opportunities",[])}
        if room and not live:
            project["buyers"]=[buyer for buyer in room["manual"] if not is_sample_buyer(buyer)]+project["buyers"]
        if body.source and not project.get("source"):
            raise HTTPException(403,"source_unavailable")
        thread={}
        if room and not body.temporary:
            thread=next((t for t in [*room["threads"],room.get("fresh")] if t and t["id"]==body.threadId),{})
        room_documents=room.get("documents",[]) if room and not body.temporary else []
        selected_ids=thread.get("sourceIds",[]) if thread else []
        all_knowledge=approved_knowledge_documents(room.get("knowledgeEntries",[])) if room and not body.temporary else []
        knowledge_documents=approved_knowledge_documents(room.get("knowledgeEntries",[]),language=body.lang) if room and not body.temporary else []
        selected_documents_now=selected_documents(room_documents,selected_ids)
        knowledge_language_missing=bool(all_knowledge and not knowledge_documents and not selected_documents_now)
        project={**project,"sourceDocuments":selected_documents_now+knowledge_documents,
                 "documentSelection":bool(selected_ids or knowledge_documents or knowledge_language_missing),
                 "hasBrandDocuments":bool(room_documents or all_knowledge),
                 "knowledgeLanguageMissing":knowledge_language_missing,
                 "knowledgeLanguages":sorted({doc["language"] for doc in all_knowledge if doc.get("language")})}
        if not body.temporary:
            if (body.selected!=thread.get("selected",[]) or body.activeId!=thread.get("activeId")
                    or (thread and body.brief!=type(body.brief).model_validate(thread["brief"]))):
                raise HTTPException(409,"conflict")
            if body.source and not thread.get("source") and not (body.command and body.command.kind=="source"):
                raise HTTPException(422,"select_source")
        try:
            if live:
                return trial.plan(store, actor, body, project, thread)
            result=run_turn(body,project,thread,may_write(actor))
            store.attest(actor,body,result)
            return result
        except ValueError:
            raise HTTPException(422,"invalid_plan") from None

    def document_actor(request, *, write=False):
        actor=require_actor(request,store)
        require_member(actor)
        if write:
            require(may_write(actor), "document_access")
        return actor

    def document_room(actor, brand_id):
        revision, archive=store.read(actor)
        view=read_view(actor,archive) or {}
        room=next((entry for entry in view.get("rooms",[]) if entry["brand"]["id"]==brand_id),None)
        if room is None and archive is None:
            project=next((item for item in projects_for(actor,archive) if item["brand"]["id"]==brand_id),None)
            if project is not None:
                return {"brand":project["brand"],"documents":[]}
        require(room is not None, "document_access")
        return room

    def document_candidate(document):
        try:
            value=BrandDocument.model_validate(document)
        except ValueError:
            raise HTTPException(422,"invalid_document") from None
        return {"document":value.model_dump(exclude_none=True)}

    @app.post("/api/pilot/documents/extract-file")
    async def document_file(request:Request, brandId:str=Form(...), file:UploadFile=File(...)):
        actor=document_actor(request,write=True)
        room=document_room(actor,brandId)
        require(len(room.get("documents",[]))<20,"document_limit")
        raw=await file.read(MAX_BYTES+1)
        try:
            document=extract_file(file.filename or "document",raw)
        except DocumentError as exc:
            store.record_job(actor,"document.extract",None,status="failed",error=str(exc))
            raise HTTPException(422,str(exc)) from None
        store.record_job(actor,"document.extract",document["id"])
        return document_candidate(document)

    @app.post("/api/pilot/documents/extract-url")
    def document_url(request:Request, body:DocumentUrl):
        actor=document_actor(request,write=True)
        room=document_room(actor,body.brandId)
        require(len(room.get("documents",[]))<20,"document_limit")
        try:
            document=extract_url(body.url)
        except DocumentError as exc:
            store.record_job(actor,"document.extract",None,status="failed",error=str(exc))
            raise HTTPException(422,str(exc)) from None
        store.record_job(actor,"document.extract",document["id"])
        return document_candidate(document)

    @app.post("/api/pilot/documents/replace-file")
    async def document_replace_file(request:Request, brandId:str=Form(...), documentId:str=Form(...),
                                   file:UploadFile=File(...)):
        actor=document_actor(request,write=True)
        room=document_room(actor,brandId)
        current=next((doc for doc in room.get("documents",[]) if doc["id"]==documentId),None)
        require(current is not None,"document_access")
        raw=await file.read(MAX_BYTES+1)
        try:
            replacement=extract_file(file.filename or current["name"],raw)
        except DocumentError as exc:
            store.record_job(actor,"document.replace",documentId,status="failed",error=str(exc))
            raise HTTPException(422,str(exc)) from None
        replacement["id"]=current["id"]
        replacement["version"]=current["version"]+1
        replacement["role"]=current.get("role","general")
        for field in ("owner","reviewBy"):
            if field in current:
                replacement[field]=current[field]
        store.record_job(actor,"document.replace",documentId)
        return document_candidate(replacement)

    @app.post("/api/pilot/documents/replace-url")
    def document_replace_url(request:Request, body:DocumentReplaceUrl):
        actor=document_actor(request,write=True)
        room=document_room(actor,body.brandId)
        current=next((doc for doc in room.get("documents",[]) if doc["id"]==body.documentId),None)
        require(current is not None,"document_access")
        try:
            replacement=extract_url(body.url)
        except DocumentError as exc:
            store.record_job(actor,"document.replace",body.documentId,status="failed",error=str(exc))
            raise HTTPException(422,str(exc)) from None
        replacement["id"]=current["id"]
        replacement["version"]=current["version"]+1
        replacement["role"]=current.get("role","general")
        for field in ("owner","reviewBy"):
            if field in current:
                replacement[field]=current[field]
        store.record_job(actor,"document.replace",body.documentId)
        return document_candidate(replacement)

    @app.post("/api/pilot/documents/jobs/file", status_code=202)
    async def document_job_file(request:Request, brandId:str=Form(...),
                                documentId:str|None=Form(None), file:UploadFile=File(...)):
        actor=document_actor(request,write=True)
        room=document_room(actor,brandId)
        if documentId:
            current=next((doc for doc in room.get("documents",[]) if doc["id"]==documentId),None)
            require(current is not None,"document_access")
            kind="document.replace"
        else:
            require(len(room.get("documents",[]))<20,"document_limit")
            kind="document.extract"
            documentId=None
        raw=await file.read(MAX_BYTES+1)
        if not raw:
            raise HTTPException(422,"empty_document")
        if len(raw)>MAX_BYTES:
            raise HTTPException(422,"file_too_large")
        job_id=store.enqueue_job(actor,kind,brandId,file.filename or "document",raw,target_id=documentId)
        return {"job":{"id":job_id,"status":"queued"}}

    @app.post("/api/pilot/documents/search")
    def document_search(request:Request, body:DocumentSearch):
        actor=document_actor(request)
        room=document_room(actor,body.brandId)
        documents=room.get("documents",[])
        if body.docIds:
            require(set(body.docIds)<={item["id"] for item in documents},"document_access")
        return {"results":retrieve(documents,body.query,limit=5,doc_ids=body.docIds or None)}

    @app.get("/api/pilot/knowledge-impact")
    def knowledge_impact(request:Request,brandId:str=Query(...,max_length=128),
                         knowledgeId:str=Query(...,max_length=128)):
        actor=require_actor(request,store)
        require_member(actor)
        return store.knowledge_impact(actor,trace_key(brandId),trace_key(knowledgeId))

    def mailbox_error(exc):
        code=str(exc)
        status=503 if code in {"mailbox_not_configured","mailbox_unavailable"} else \
            409 if code in {"mailbox_disconnected","mailbox_reauthorize"} else 422
        raise HTTPException(status,code) from None

    def mailbox_actor(request):
        actor = require_actor(request, store)
        require_member(actor)
        require(may_write(actor) and (port != 55222 or actor.name == "willy"), "mailbox_access")
        _, archive = store.read(actor)
        require(any(project["brand"]["id"] == BRAND for project in projects_for(actor, archive)), "mailbox_access")
        return actor

    @app.get("/api/pilot/mailbox")
    def mailbox_status(request:Request):
        return mailbox.status(mailbox_actor(request))

    @app.post("/api/pilot/mailbox/start")
    def mailbox_start(request:Request, body: MailboxStart):
        actor = mailbox_actor(request)
        try:
            result = mailbox.start(actor, body.threadId)
            response = JSONResponse({"authUrl": result["authUrl"]})
            response.set_cookie("pilot_gmail_flow", result["binding"], max_age=600, httponly=True,
                                samesite="lax", path="/")
            return response
        except MailboxError as exc:
            mailbox_error(exc)

    @app.get("/api/pilot/mailbox/callback")
    def mailbox_callback(request: Request, state:str="",code:str=""):
        params = {"mailbox": "error"}
        try:
            thread_id, success = mailbox.finish(state,code,request.cookies.get("pilot_gmail_flow"))
            if thread_id:
                params["c"] = thread_id
            if success:
                params["mailbox"] = "connected"
        except (MailboxError, HTTPException, OSError):
            pass
        response = RedirectResponse("/?" + urlencode(params), status_code=303)
        response.delete_cookie("pilot_gmail_flow", path="/")
        return response

    def mailbox_room(actor, brand_id):
        revision, archive = store.read(actor)
        view = read_view(actor, archive) or {}
        room = next((entry for entry in view.get("rooms", []) if entry["brand"]["id"] == brand_id), None)
        require(room and room["enabled"] and brand_id == BRAND, "mailbox_access")
        return revision, room

    @app.post("/api/pilot/mailbox/sync")
    def mailbox_sync(request:Request,body:MailboxSync):
        actor = mailbox_actor(request)
        revision, room = mailbox_room(actor, body.brandId)
        try:
            items = mailbox.sync(actor, room.get("buyerContacts", []))
            require(store.read(actor)[0] == revision, "mailbox_changed")
            return {"items": items}
        except MailboxError as exc:
            mailbox_error(exc)

    @app.post("/api/pilot/mailbox/thread")
    def mailbox_thread(request:Request,body:MailboxThread):
        actor = mailbox_actor(request)
        revision, room = mailbox_room(actor, body.brandId)
        item = next((entry for entry in room.get("mailboxItems", []) if entry["id"] == body.itemId), None)
        require(item and item.get("buyerId") and item["state"] == "review" and
                any(contact["buyerId"] == item["buyerId"] and contact["email"] == item["sender"]
                    for contact in room.get("buyerContacts", [])), "mailbox_sender")
        try:
            message = mailbox.thread(actor, item)
            require(store.read(actor)[0] == revision, "mailbox_changed")
            return message
        except MailboxError as exc:
            mailbox_error(exc)

    @app.post("/api/pilot/mailbox/disconnect")
    def mailbox_disconnect(request:Request,body:Disconnect):
        actor = mailbox_actor(request)
        with store.connect() as conn:
            conn.execute("DELETE FROM studio_pilot.gmail_oauth_states WHERE actor_id=%s", (actor.id,))
        return mailbox.disconnect(actor, revoke_project=body.revokeProject)

    return app
