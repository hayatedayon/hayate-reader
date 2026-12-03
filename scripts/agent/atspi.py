#!/usr/bin/env python3
"""動いているアプリの、読み上げ (スクリーンリーダー) に渡るアクセシビリティの木を AT-SPI から出す。

使い方 (アプリは HAYATE_AT_SPI=1 で起動する。`node scripts/agent/app.js start` は既定で AT-SPI を使わない):
  HAYATE_AT_SPI=1 node scripts/agent/app.js start --book vertical
  python3 scripts/agent/atspi.py [--find 名前の一部] [--role ロール] [--depth N] [--focus] [--live]

- 何も付けなければ、アプリの木全体を、role・名前・状態で出す (本文の iframe の中の文書も)。
- --find / --role: 名前に含む・role が合う節とその子だけを出す。
- --focus: いまフォーカスのある節の role と名前だけを出す。
- --live: フォーカスと関係なく、aria-live (live 属性を持つ) 領域とその文字を出す。
音は出さない (スクリーンリーダー本体は動かさず、木を読むだけ)。
"""
import argparse
import sys

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi  # noqa: E402

STATES = {
    "focused": Atspi.StateType.FOCUSED,
    "selected": Atspi.StateType.SELECTED,
    "checked": Atspi.StateType.CHECKED,
    "pressed": Atspi.StateType.PRESSED,
    "expanded": Atspi.StateType.EXPANDED,
    "expandable": Atspi.StateType.EXPANDABLE,
    "modal": Atspi.StateType.MODAL,
    "disabled": None,
    "editable": Atspi.StateType.EDITABLE,
    "focusable": Atspi.StateType.FOCUSABLE,
    "showing": Atspi.StateType.SHOWING,
}


def describe(node):
    try:
        role = node.get_role_name()
        name = node.get_name() or ""
        states = node.get_state_set()
        flags = [label for label, state in STATES.items() if state is not None and states.contains(state)]
        if not states.contains(Atspi.StateType.ENABLED):
            flags.append("disabled")
        attrs = node.get_attributes() or {}
        extra = []
        for key in ("live", "container-live", "level", "xml-roles", "tag", "valuetext"):
            if key in attrs:
                extra.append(f"{key}={attrs[key]}")
        value = ""
        try:
            iface = node.get_value_iface()
            if iface is not None:
                value = f" value={iface.get_current_value()}[{iface.get_minimum_value()}..{iface.get_maximum_value()}]"
        except Exception:
            pass
        return f"{role} {name!r}{value} [{' '.join(flags)}] {' '.join(extra)}".rstrip()
    except Exception as error:  # 木は動いている最中に変わる
        return f"(unreadable: {error})"


def children(node):
    try:
        return [node.get_child_at_index(i) for i in range(node.get_child_count())]
    except Exception:
        return []


def walk(node, depth, max_depth, out, matcher=None, matched=False):
    if node is None or depth > max_depth:
        return
    text = describe(node)
    here = matched or matcher is None or matcher(node)
    if here:
        out.append("  " * depth + text)
    for child in children(node):
        walk(child, depth + 1, max_depth, out, matcher, here)


def find_app():
    desktop = Atspi.get_desktop(0)
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if app and "hayate" in (app.get_name() or "").lower():
            return app
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--find")
    parser.add_argument("--role")
    parser.add_argument("--depth", type=int, default=40)
    parser.add_argument("--focus", action="store_true")
    parser.add_argument("--live", action="store_true")
    args = parser.parse_args()
    app = find_app()
    if app is None:
        sys.exit("The app is not on the accessibility bus (start it with HAYATE_AT_SPI=1)")
    out = []
    if args.focus:
        def look(node, depth=0):
            if node is None or depth > 60:
                return None
            if node.get_state_set().contains(Atspi.StateType.FOCUSED):
                return node
            for child in children(node):
                found = look(child, depth + 1)
                if found:
                    return found
            return None
        node = look(app)
        print(describe(node) if node else "(no focused node)")
        return
    if args.live:
        def live(node, depth=0):
            if node is None or depth > 60:
                return
            attrs = node.get_attributes() or {}
            if "live" in attrs or "container-live" in attrs and node.get_role_name() in ("status", "alert", "log"):
                text = ""
                try:
                    text = Atspi.Text.get_text(node.get_text_iface(), 0, -1) if node.get_text_iface() else ""
                except Exception:
                    pass
                out.append(f"{describe(node)} text={text!r}")
            for child in children(node):
                live(child, depth + 1)
        live(app)
        print("\n".join(out) or "(no live regions)")
        return
    matcher = None
    if args.find or args.role:
        needle = (args.find or "").lower()
        matcher = lambda n: (not needle or needle in (n.get_name() or "").lower()) and (not args.role or n.get_role_name() == args.role)  # noqa: E731
    walk(app, 0, args.depth, out, matcher)
    print("\n".join(out))


if __name__ == "__main__":
    main()
