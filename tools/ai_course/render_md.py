#!/usr/bin/env python3
"""Збирає читабельну версію курсу з JSON: python3 render_md.py <content/ai> <out.md>"""
import json, sys, glob, os
root, out = sys.argv[1], sys.argv[2]
L = ["# Курс «Спілкування з ШІ» — Vmiko", "", "CoLaba Production · 6 модулів × 5 днів · ~30 хв на день", ""]
tot_ex = tot_min = 0
TYPE = {"card": "Теорія", "choice": "Задача", "prompt": "Практика: напиши промпт", "milestone": "Підсумок"}
for m in range(1, 7):
    files = sorted(glob.glob(os.path.join(root, f"m{m}", "day*.json")), key=lambda p: int(p.split("day")[-1].split(".")[0]))
    if not files: continue
    for f in files:
        d = json.load(open(f, encoding="utf-8"))
        if d["day"] == 1: L += ["", f"---", "", f"# {d['module']}", ""]
        mins = sum(e["minutes"] for e in d["exercises"])
        tot_ex += len(d["exercises"]); tot_min += mins
        L += [f"## {d['module']} · День {d['day']}. {d['title']}", f"*{len(d['exercises'])} вправ · {mins} хв*", ""]
        for e in d["exercises"]:
            L += [f"### {e['title']}", f"*{TYPE.get(e['type'], e['type'])} · {e['minutes']} хв*", ""]
            for s in e.get("screens", []): L += [s, ""]
            q = e.get("question") or (e if e["type"] == "choice" else None)
            if q:
                L += [f"**Питання.** {q['prompt']}", ""]
                for o in q["options"]:
                    L += [f"- {'✅' if o['correct'] else '▫️'} {o['text']} — _{o['explain']}_"]
                L += [""]
            if e["type"] == "prompt":
                L += [f"**Завдання.** {e['task']}", "", "**Критерії оцінки:**"] + [f"- {r}" for r in e["rubric"]] + [""]
                L += ["**Підказки:**"] + [f"{i}. {h}" for i, h in enumerate(e["hints"], 1)] + [""]
                L += ["**Зразок сильного промпту:**", "", "> " + e["sample"].replace("\n", "\n> "), "", f"_{e['success']}_", ""]
            if e["type"] == "milestone":
                L += [f"**Бейдж:** {e['badge']['title']} — {e['badge'].get('text','')}", f"**Кнопка:** {e['cta']}", ""]
L.insert(3, f"Разом: {tot_ex} вправ, {tot_min} хв (~{round(tot_min/60)} год)")
open(out, "w", encoding="utf-8").write("\n".join(L))
print(out, tot_ex, tot_min)
