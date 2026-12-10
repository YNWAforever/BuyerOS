"use client";
import { useEffect, useState } from "react";
import { salesTasks } from "@/services/live/sales-tasks";
import { salesOutputs } from "@/services/live/sales-outputs";
import type { SalesSchema as S } from "@/services/live/sales-transport";
import { downloadExport } from "@/services/live/exports";
import { OutputPanel, OutputRevision, outputPath, outputTitle } from "./output-panel";
import { readProjectBuyer } from "@/services/live/buyers";
import { salesError, type SalesProps } from "./workspace";
import { conversationHomeEnabled } from "../conversation-home";
import { useSalesCapability } from "./capability";
import { FormalDraft } from "./formal-draft";
import { NativeAction } from "./native-action";

type Collection=S["OutputCollectionResponse"]["data"];
const PAGE_SIZE=20;
export function SalesDocuments({
  client,
  session,
  t,
  navigate,
  pathname,
  native,
  locale = "en",
  admissionEnabled = conversationHomeEnabled(
    process.env.NEXT_PUBLIC_CONVERSATION_HOME,
  ),
}: {
  admissionEnabled?: boolean;
  pathname?: string;
  native?: S["NativeRef"];
  locale?: SalesProps["locale"];
} & Omit<SalesProps, "locale">) {
  const capability = useSalesCapability(client, session, admissionEnabled);
  const admissionAllowed = admissionEnabled && capability.status === "enabled";
  const identity = session.identity(),
    api = salesOutputs(client, session);
  const [canEdit, setCanEdit] = useState(false);
  const [offset, setOffset] = useState(0), [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState<Collection|null>(null);
  const [readError, setReadError] = useState("");
  const [buyerLabels, setBuyerLabels] = useState<ReadonlyMap<string,string>>(()=>new Map());
  const [rows, setRows] = useState<S["OutputVersion"][]>([]),
    [versions, setVersions] = useState<S["OutputVersion"][]>([]),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [artifact, setArtifact] = useState<S["NativeRef"] | null>(null);
  const artifactId =
    artifact?.id ??
    (typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get("export"));
  const parts = pathname?.split("/") ?? [],
    id = parts[3],
    revision = parts[4] === "versions" ? Number(parts[5]) : undefined;
  useEffect(() => {
    if (id) return;
    let active = true;
    void api.list(native, offset, PAGE_SIZE).then(result=>{
      if (!active) return;
      if (result.offset!==offset||result.limit!==PAGE_SIZE||!Number.isSafeInteger(result.total)||result.total<0||!Array.isArray(result.items)||result.items.length>PAGE_SIZE)
        throw new Error('Invalid report page');
      if (!result.items.length&&offset>0&&offset>=result.total) setOffset(Math.max(0,Math.floor((result.total-1)/PAGE_SIZE)*PAGE_SIZE));
      else setPage(result);
    }).catch(error=>{if(active)setReadError(salesError(error));});
    return ()=>{active=false;};
  }, [api, id, native, offset, attempt]);

  useEffect(() => {
    if (!id) return;
    let active = true;
    void api.get(id, revision).then(output=>{
      if (!active) return;
      if (output.id!==id||revision!==undefined&&output.revision!==revision) throw new Error('Report revision unavailable');
      setRows([output]);
    }).catch(error=>{if(active)setReadError(salesError(error));});
    if (id)
      void api
        .permissions(id)
        .then((p) => {
          if (active) setCanEdit(p.can_edit);
        })
        .catch(() => {
          if (active) setCanEdit(false);
        });
    if (id)
      void api
        .versions(id)
        .then((v) => {
          if (active) setVersions(v.outputs);
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [api, id, revision, attempt]);

  const selected=rows[0];
  useEffect(()=>{
    if (!selected||selected.availability!=="available") return;
    const ids=[...new Set(selected.native_refs.filter(ref=>ref.surface==='buyer').map(ref=>ref.id))];
    if (!ids.length) return;
    const controller=new AbortController();
    void (async()=>{
      const names=new Map<string,string>();
      for (let i=0;i<ids.length;i+=6){
        const buyers=await Promise.allSettled(ids.slice(i,i+6).map(buyerId=>readProjectBuyer(client,session,buyerId,controller.signal)));
        if (controller.signal.aborted||!session.isCurrent(identity)) return;
        for (const result of buyers) if(result.status==='fulfilled'){
          const {id:buyerId,name,normalized_domain:domain}=result.value;
          names.set(buyerId,domain?`${name} · ${domain}`:name);
        }
        setBuyerLabels(new Map(names));
      }
    })();
    return ()=>controller.abort();
  }, [client,session,identity,selected]);

  function showPage(next:number){setPage(null);setReadError('');setOffset(next);}
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      await fn();
    } catch (e) {
      if (session.isCurrent(identity)) {
        setNotice(salesError(e));
        setArtifact(null);
      }
    } finally {
      if (session.isCurrent(identity)) setBusy(false);
    }
  }
  async function approveExport(
    output: S["OutputVersion"],
    format: "markdown" | "pdf",
  ) {
    const ref = await api.export(output.id, {
      revision: output.revision,
      format,
      approved: true,
    });
    if (session.isCurrent(identity)) setArtifact(ref);
  }
  return (
    <section className="sales-workspace" aria-label={t(native ? "Linked outputs" : "Saved reports")}>
      {id ? <button type="button" onClick={()=>navigate('/app/documents')}>{t('All documents')}</button> :
        <h2>{t(native ? "Linked outputs" : "Saved reports")}</h2>}
      {notice && <p role="alert">{t(notice)}</p>}
      {readError&&<div><p role="alert">{t(readError)}</p>
        <button type="button" onClick={()=>{setReadError('');setAttempt(value=>value+1);}}>{t('Retry loading')}</button>
      </div>}
      {!readError&&!(id?selected:page)&&<p role="status">{t('Loading saved reports…')}</p>}
      {!id&&page&&<p role="status">{page.items.length?
        t('Reports {first}–{last} of {total}').replace('{first}',String(page.offset+1))
          .replace('{last}',String(page.offset+page.items.length)).replace('{total}',String(page.total)):
        t('No saved reports.')}</p>}
      {!id&&(offset>0||page&&page.total>PAGE_SIZE)&&<div className="inline" aria-label={t('Report pages')} role="group">
        <button type="button" disabled={offset===0} onClick={()=>showPage(offset-PAGE_SIZE)}>{t('Previous reports')}</button>
        <button type="button" disabled={!page||page.offset+PAGE_SIZE>=page.total||offset+PAGE_SIZE>10000}
          onClick={()=>showPage(offset+PAGE_SIZE)}>{t('Next reports')}</button>
      </div>}
      {id && selected && (
        <label>
          {t("Revision")}
          <select
            value={revision ?? rows[0]?.revision ?? ""}
            onChange={(e) => navigate(outputPath(id, Number(e.target.value)))}
          >
            {!versions.some(v=>v.revision===selected.revision)&&<option value={selected.revision}>{selected.revision}</option>}
            {versions.map((v) => (
              <option key={v.revision} value={v.revision}>
                {v.revision}
              </option>
            ))}
          </select>
        </label>
      )}
      {(id?rows:page?.items??[]).map((o) => (
        <div key={o.id + o.revision}>
          {id ? (
            <>
              {admissionAllowed && (
                <button
                  onClick={() => {
                    salesTasks(client, session).drafts.set("new", {
                      text: "",
                      sources: [
                        {
                          id: o.id,
                          version: o.revision,
                          kind: "output",
                          locator: "output:" + o.id,
                          retention_class: "durable",
                        },
                      ],
                    });
                    navigate("/app/discussions/new");
                  }}
                >
                  {t("New discussion with this output")}
                </button>
              )}
              <OutputPanel output={o} {...{t,navigate,buyerLabels,locale}} />
              {o.availability === "available" && (
                <>
                  {canEdit && (
                    <NativeAction
                      output={o}
                      {...{api,t,buyerLabels}}
                      onSaved={() => setNotice("Saved to buyer")}
                    />
                  )}
                  <p>{t("Export the selected revision?")}</p>
                  {(["markdown", "pdf"] as const).map((format) => (
                    <button
                      key={format}
                      disabled={busy}
                      onClick={() => void run(() => approveExport(o, format))}
                    >
                      {t("Approve export")} · {format.toUpperCase()}
                    </button>
                  ))}
                  {canEdit &&
                    ["outreach_preparation", "followup_preparation"].includes(
                      o.kind,
                    ) && (
                      <FormalDraft
                        {...{ client, session, t, navigate }}
                        output={o}
                      />
                    )}
                </>
              )}
            </>
          ) : (
            <button type="button" className="saved-report-entry" data-output-id={o.id} onClick={() => navigate(outputPath(o.id, o.revision))}>
              <strong>{outputTitle(o,t)}</strong>
              <span><OutputRevision output={o} {...{t,locale}}/></span>
            </button>
          )}
        </div>
      ))}
      {artifactId && (
        <>
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const blob = await downloadExport(client, session, artifactId);
                if (session.isCurrent(identity)) {
                  const url = URL.createObjectURL(blob),
                    a = document.createElement("a");
                  a.href = url;
                  a.download =
                    blob.type === "application/pdf"
                      ? "report.pdf"
                      : "report.md";
                  a.click();
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                }
              })
            }
          >
            {t("Open authorised export")}
          </button>
          {admissionAllowed && (
            <button onClick={() => navigate("/app/discussions/new")}>
              {t("New discussion")}
            </button>
          )}
        </>
      )}
    </section>
  );
}
