"""Pure move rules for stunterm issue cards. Standard library only, no I/O."""
from dataclasses import dataclass

STATUSES = ("backlog", "todo", "in_progress", "in_review", "done", "cancelled")
PRIORITIES = ("none", "urgent", "high", "medium", "low")


class Refused(Exception):
    pass


@dataclass(frozen=True)
class Card:
    status: str
    flag: str = "none"
    reason: str = ""


def apply(card: Card, event: str, actor: str, value: str = "") -> Card:
    if event == "start":
        if actor != "owner":
            raise Refused(f"{actor} may not start a card")
        if card.status in ("done", "cancelled"):
            raise Refused(f"cannot start a {card.status} card")
        return Card("in_progress")
    if event == "move":
        if actor != "owner":
            raise Refused(f"{actor} may not move a card")
        if value not in STATUSES:
            raise Refused(f"unknown status {value!r}")
        return Card(value)
    if event == "take":
        if actor not in ("owner", "agent"):
            raise Refused(f"{actor} may not take a card")
        if card.status != "todo":
            raise Refused(f"{card.status} cards cannot be taken; only Todo")
        return Card("in_progress")
    if event == "handoff":
        if actor not in ("owner", "agent"):
            raise Refused(f"{actor} may not hand off a card")
        if card.status in ("done", "cancelled"):
            raise Refused(f"cannot hand off a {card.status} card")
        return Card(card.status, card.flag, card.reason)
    if event == "review":
        if actor not in ("owner", "agent"):
            raise Refused(f"{actor} may not review a card")
        if card.status in ("done", "cancelled"):
            raise Refused(f"cannot review a {card.status} card")
        return Card("in_review")
    if event == "block":
        if actor not in ("owner", "agent"):
            raise Refused(f"{actor} may not block a card")
        if card.status in ("done", "cancelled"):
            raise Refused(f"cannot block a {card.status} card")
        return Card("in_progress", "needs-you", value)
    if event == "working":
        if actor != "system":
            raise Refused(f"{actor} may not send working")
        if card.status in ("in_progress", "in_review"):
            return Card("in_progress")
        return Card(card.status, card.flag, card.reason)
    if event == "blocked":
        if actor != "system":
            raise Refused(f"{actor} may not send blocked")
        if card.status in ("in_progress", "in_review"):
            return Card("in_progress", "needs-you", value)
        return Card(card.status, card.flag, card.reason)
    if event == "turn_end":
        if actor != "system":
            raise Refused(f"{actor} may not send turn_end")
        if card.status == "in_progress":
            return Card("in_review")
        return Card(card.status, card.flag, card.reason)
    if event == "failed":
        if actor != "system":
            raise Refused(f"{actor} may not send failed")
        if card.status == "in_progress":
            return Card("in_progress", "failed", value)
        return Card(card.status, card.flag, card.reason)
    raise Refused(f"unknown event {event!r}")