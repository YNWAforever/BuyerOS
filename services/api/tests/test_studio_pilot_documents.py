"""Offline document extraction, chunking and keyword citation tests."""
import io
import zipfile

import pytest
from buyeros_api.studio_pilot.documents import (
    DocumentError, _html_text, _safe_url, answer_from_documents, approved_knowledge_documents, chunks_for, contextual_query,
    expand_query, extract_file, retrieve, selected_documents,
)
from buyeros_api.studio_pilot.schema import Brand


def test_markdown_document_chunks_and_retrieval_return_citations():
    raw = (
        "# Engagement overview\n\n"
        "Northstar Advisory provides sales operations advisory for B2B teams. "
        "The discovery workshop is delivered remotely.\n\n"
        "# Scope and deliverables\n\n"
        "The first phase covers pipeline review, forecasting templates and a weekly operating cadence. "
        "Deliverables include a working forecast model and an action plan.\n\n"
        "# Timeline and budget\n\n"
        "Typical engagements begin with a two-week discovery phase. "
        "Budget and fees depend on the agreed scope and number of teams.\n"
    ).encode()
    document = extract_file("northstar-brief.md", raw)
    assert document["sourceType"] == "md" and document["name"] == "northstar-brief.md"
    assert any(chunk.get("heading") == "Scope and deliverables" for chunk in document["chunks"])
    hits = retrieve([document], "weekly forecast deliverables scope", limit=2)
    assert hits and hits[0]["docName"] == "northstar-brief.md"
    assert hits[0]["chunkId"] and hits[0]["text"] and hits[0]["score"] > 0
    assert "forecast" in hits[0]["text"].lower()


def test_docx_extraction_reads_paragraphs():
    xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        '<w:body><w:p><w:r><w:t>Discovery workshop covers current sales process.</w:t></w:r></w:p>'
        '<w:p><w:r><w:t>Deliverables include a pipeline review and forecast model.</w:t></w:r></w:p>'
        '</w:body></w:document>'
    )
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as docx:
        docx.writestr("word/document.xml", xml)
    document = extract_file("proposal.docx", archive.getvalue())
    assert document["sourceType"] == "docx"
    assert document["chunks"]
    assert "pipeline review" in " ".join(chunk["text"] for chunk in document["chunks"]).lower()


def test_unsupported_empty_and_oversized_document_fail_closed():
    with pytest.raises(DocumentError):
        extract_file("notes.exe", b"MZ")
    with pytest.raises(DocumentError):
        extract_file("empty.txt", b"")
    with pytest.raises(DocumentError):
        chunks_for("x" * 100)
        extract_file("long.txt", ("word " * 20000).encode())


def test_html_extraction_and_url_guards():
    title, text = _html_text(
        "<html><head><title>Northstar Advisory</title><script>bad()</script></head>"
        "<body><h1>Scope</h1><p>Discovery workshop for sales teams.</p></body></html>"
    )
    assert title == "Northstar Advisory"
    assert "Discovery workshop" in text and "bad()" not in text
    with pytest.raises(DocumentError):
        _safe_url("http://example.com/brief")
    with pytest.raises(DocumentError):
        _safe_url("https://localhost/brief")


def test_selected_documents_drop_foreign_or_missing_ids_without_fallback():
    first = extract_file("northstar-advisory.md", b"# Deliverables\n\nForecast model and weekly cadence.\n")
    second = extract_file("northstar-scope.md", b"# Scope\n\nDiscovery workshop for B2B sales teams.\n")
    assert selected_documents([first, second], ["missing", second["id"], first["id"], first["id"]]) == [
        second, first,
    ]
    assert selected_documents([first], ["foreign-brand-document"]) == []


def test_answer_from_documents_returns_the_matching_passage_and_citation():
    document = extract_file(
        "northstar-advisory.md",
        b"# Scope\n\nDiscovery workshop covers the current sales process and pipeline review.\n\n"
        b"# Deliverables\n\nDeliverables include a forecast model and weekly operating cadence.\n\n"
        b"# Budget\n\nFees depend on scope, teams and timeline.\n",
    )
    answer = answer_from_documents([document], "What deliverables are included in the brief?", language="en")
    assert answer["supported"] is True
    assert "forecast model" in answer["title"] and "weekly operating cadence" in answer["title"]
    citation = answer["citation"]
    assert citation["docId"] == document["id"]
    assert citation["docName"] == "northstar-advisory.md"
    assert citation["docVersion"] == 1
    assert citation["heading"] == "Deliverables"
    assert citation["chunkId"] == "c2"
    assert "Deliverables include a forecast model and weekly operating cadence." in citation["excerpt"]
    assert "Discovery workshop" in citation["contextBefore"]
    assert "Fees depend" in citation["contextAfter"]
    assert answer["citations"] == [citation]
    assert not any(word in str(answer).lower() for word in ("golden resources", "rice", "packaging"))


def test_answer_from_documents_does_not_search_unselected_documents():
    selected = extract_file("northstar-advisory.md", b"# Scope\n\nDiscovery workshop only.\n")
    other = extract_file("other.md", b"# Deliverables\n\nDeliverables include a forecast model.\n")
    assert answer_from_documents([selected], "What deliverables are included in the brief?")["supported"] is False
    assert "forecast model" not in str(answer_from_documents([selected], "What deliverables are included?"))
    assert answer_from_documents([selected, other], "What deliverables are included?")["supported"] is True


def test_role_metadata_boosts_matching_sources_but_never_adds_unrelated_hits():
    text = b"# Services\n\nOur advisory engagement covers discovery, a working forecast model and weekly review.\n"
    general = {**extract_file("northstar.md", text), "role": "general"}
    offer = {**extract_file("northstar.md", text), "role": "offer"}
    hits = retrieve([general, offer], "What deliverables are included in the service scope?", limit=2)
    assert [hit["docId"] for hit in hits] == [offer["id"], general["id"]]
    assert hits[0]["role"] == "offer" and hits[0]["score"] > hits[1]["score"]
    unrelated = {**extract_file("garden.md", b"# Gardening\n\nWater roses in spring.\n"), "role": "profile"}
    assert retrieve([unrelated], "Tell me about the company background and certifications") == []


def test_document_roles_accept_known_values_and_partnership_playbook_is_supported():
    document = extract_file("brief.md", b"# Scope\n\nDiscovery workshop.\n")
    assert document["role"] == "general"
    document["role"] = "offer"
    assert Brand.model_validate({
        "id": "northstar", "name": "Northstar Advisory", "project": "UK", "market": "UK",
        "product": "Advisory", "positioning": "B2B sales operations", "tone": "Direct",
        "criteria": "Mid-market", "exclusions": "None", "playbook": "partnership",
    }).playbook == "partnership"
    with pytest.raises(ValueError):
        from buyeros_api.studio_pilot.schema import BrandDocument
        BrandDocument.model_validate({**document, "role": "made-up"})


def test_only_current_approved_knowledge_entries_become_citable_and_expiry_excludes_them():
    entries = [
        {"id": "k1", "role": "objection", "title": "Pricing concern", "status": "approved",
         "version": 2, "approvedAt": "2026-12-15T00:00:00Z", "reviewBy": "2026-12-31",
         "body": "Offer a scoped discovery call before discussing fees."},
        {"id": "k2", "role": "proof", "title": "Old proof", "status": "approved", "version": 1,
         "reviewBy": "2020-01-01", "body": "Expired claim."},
        {"id": "k3", "role": "offer", "title": "Draft scope", "status": "draft", "version": 1,
         "body": "Not approved yet."},
    ]
    docs = approved_knowledge_documents(entries, today="2026-12-16")
    assert [doc["id"] for doc in docs] == ["knowledge:k1"]
    assert docs[0]["name"] == "Approved answer · Pricing concern" and docs[0]["version"] == 2
    answer = answer_from_documents(docs, "How should we handle a pricing concern?", language="en")
    assert answer["supported"] is True
    assert answer["citation"]["docId"] == "knowledge:k1"
    assert answer["citation"]["chunkId"] == "approved"
    assert "scoped discovery call" in answer["title"]
    assert approved_knowledge_documents(entries[:2], today="2027-01-01") == []


def test_contextual_query_and_brand_glossary_resolve_local_followups():
    assert "how are fees calculated" in contextual_query(
        "What about the fees?", ["What deliverables are included?", "How are fees calculated?"],
    ).lower()
    expanded = expand_query("服務範圍同交付包括啲咩？", "服務範圍 = scope\n交付 = deliverables")
    assert "scope" in expanded and "deliverables" in expanded
    assert contextual_query("What is the minimum order?", ["Unrelated earlier question"]) == "What is the minimum order?"
