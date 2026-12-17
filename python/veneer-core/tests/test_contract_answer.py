"""`is_contract_answer` for a status that is not a number. Before the health refactor (PR 40) it
compared the status with `==`, so a status that is not hashable gave False.
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from veneer.functions import is_contract_answer


def answer(kind: str) -> bytes:
    return json.dumps({"ok": False, "error": {"kind": kind}}).encode()


@pytest.mark.parametrize("status", [[404], [500], {"a": 1}, ([404],)])
def test_is_contract_answer_is_false_for_a_status_that_is_not_hashable(status: Any) -> None:
    assert is_contract_answer(status, answer("not-found")) is False
    assert is_contract_answer(status, answer("failed")) is False


@pytest.mark.parametrize(
    ("status", "kind", "expected"),
    [
        (404, "not-found", True),
        (500, "failed", True),
        (404.0, "not-found", True),
        (404, "failed", False),
        (500, "not-found", False),
        (None, "failed", False),
        ("404", "not-found", False),
    ],
)
def test_is_contract_answer_checks_the_kind_of_each_status(
    status: Any, kind: str, expected: bool
) -> None:
    assert is_contract_answer(status, answer(kind)) is expected
