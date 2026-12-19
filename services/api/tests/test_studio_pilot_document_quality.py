"""Measured Phase 7C document retrieval quality across two fictional brands."""
from pathlib import Path
import json

from buyeros_api.studio_pilot.documents import (
    answer_from_documents, expand_query, extract_file, retrieve,
)


FIXTURE = Path(__file__).with_name("fixtures") / "studio_document_quality.json"


def load_fixture():
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def test_retrieval_and_citations_meet_phase7c_quality_gate():
    data = load_fixture()
    documents = {
        key: extract_file(spec["name"], spec["markdown"].encode())
        for key, spec in data["brands"].items()
    }
    selected = list(documents.values())
    recall = citations = answers = 0
    misses = []
    for case in data["cases"]:
        expected = documents[case["brand"]]
        glossary = data["brands"][case["brand"]]["glossary"]
        heading = case["heading"]
        expected_chunk = next(chunk for chunk in expected["chunks"] if chunk.get("heading") == heading)
        query = expand_query(case["query"], glossary)
        hits = retrieve(selected, query, limit=3)
        if expected_chunk["id"] in {hit["chunkId"] for hit in hits if hit["docId"] == expected["id"]}:
            recall += 1
        else:
            misses.append(("recall", case["query"], heading, [hit["heading"] for hit in hits]))
        language = "zh" if any("\u4e00" <= char <= "\u9fff" for char in case["query"]) else "en"
        result = answer_from_documents(selected, case["query"], language=language, glossary=glossary)
        primary = result.get("citation") or {}
        exact = primary.get("docId") == expected["id"] and primary.get("chunkId") == expected_chunk["id"]
        if exact:
            citations += 1
        else:
            misses.append(("citation", case["query"], heading, primary.get("heading"), primary.get("docName")))
        searchable = (result.get("title", "") + " " + primary.get("excerpt", "")).casefold()
        if result.get("supported") and case["phrase"].casefold() in searchable:
            answers += 1
        else:
            misses.append(("answer", case["query"], case["phrase"], result.get("title")))
    total = len(data["cases"])
    assert total >= 60
    assert recall / total >= 0.90, misses
    assert citations / total >= 0.90, misses
    assert answers / total >= 0.90, misses


def test_multi_document_answer_cites_relevant_files_and_flags_numeric_conflict():
    first = extract_file(
        "proposal-a.md",
        b"# Timeline\n\nImplementation takes 14 days after approval.\n",
    )
    second = extract_file(
        "proposal-b.md",
        b"# Timeline\n\nImplementation takes 21 days after approval.\n",
    )
    unrelated = extract_file(
        "handbook.md",
        b"# Office\n\nParking is available on level two.\n",
    )
    result = answer_from_documents(
        [first, second, unrelated], "How many days does implementation take?", language="en",
    )
    assert result["supported"] is True
    assert result["conflict"] is True
    assert len(result["citations"]) == 2
    assert {citation["docId"] for citation in result["citations"]} == {first["id"], second["id"]}
    assert all(citation["docId"] != unrelated["id"] for citation in result["citations"])
    assert "different values" in result["detail"].lower()
