import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bin"))

from stuntman_issue_rules import Card, Refused, apply


def go(status, event, actor, value="", flag="none"):
    c = apply(Card(status, flag), event, actor, value)
    return (c.status, c.flag)


class TestIssueRules(unittest.TestCase):
    def test_move_table(self):
        for start in ("backlog", "todo", "in_progress", "in_review"):
            self.assertEqual(go(start, "start", "owner"), ("in_progress", "none"))
        self.assertEqual(go("in_review", "working", "system"), ("in_progress", "none"))
        self.assertEqual(go("in_progress", "working", "system", flag="needs-you"), ("in_progress", "none"))
        self.assertEqual(go("in_progress", "blocked", "system", "permission"), ("in_progress", "needs-you"))
        self.assertEqual(go("in_progress", "turn_end", "system"), ("in_review", "none"))
        self.assertEqual(go("in_progress", "failed", "system", "exit 3"), ("in_progress", "failed"))
        self.assertEqual(go("todo", "review", "agent"), ("in_review", "none"))
        self.assertEqual(go("backlog", "block", "agent", "need a key"), ("in_progress", "needs-you"))
        self.assertEqual(go("in_review", "move", "owner", "done"), ("done", "none"))
        self.assertEqual(go("done", "move", "owner", "todo"), ("todo", "none"))

    def test_take_only_from_todo(self):
        for actor in ("agent", "owner"):
            self.assertEqual(go("todo", "take", actor), ("in_progress", "none"))
        for status in ("backlog", "in_progress", "in_review", "done", "cancelled"):
            with self.assertRaises(Refused) as caught:
                apply(Card(status), "take", "agent")
            self.assertEqual(str(caught.exception), f"{status} cards cannot be taken; only Todo")
        for actor in ("system", "robot"):
            with self.assertRaises(Refused):
                apply(Card("todo"), "take", actor)

    def test_handoff_never_moves(self):
        for status in ("backlog", "todo", "in_progress", "in_review"):
            self.assertEqual(go(status, "handoff", "agent", "next step"), (status, "none"))
            self.assertEqual(go(status, "handoff", "owner", "next step"), (status, "none"))
        for status in ("done", "cancelled"):
            with self.assertRaises(Refused):
                apply(Card(status), "handoff", "agent", "x")

    def test_terminal_events_leave_resting_cards_alone(self):
        for status in ("backlog", "todo", "done", "cancelled"):
            for event in ("working", "blocked", "turn_end", "failed"):
                self.assertEqual(go(status, event, "system"), (status, "none"))

    def test_refusals(self):
        for status, event, actor, value in [
            ("in_review", "move", "agent", "done"), ("todo", "start", "agent", ""),
            ("in_review", "move", "system", "done"), ("done", "review", "agent", ""),
            ("cancelled", "block", "agent", ""), ("done", "start", "owner", ""),
            ("todo", "move", "owner", "shipped"), ("todo", "explode", "owner", ""),
        ]:
            with self.assertRaises(Refused):
                apply(Card(status), event, actor, value)


if __name__ == "__main__":
    unittest.main()