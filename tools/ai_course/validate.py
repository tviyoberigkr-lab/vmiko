#!/usr/bin/env python3
"""Перевірка контенту курсу «Спілкування з ШІ» (Vmiko). Запуск: python3 validate.py <файл.json|папка> ..."""
import json, sys, re, glob, os, datetime
STALE_DAYS=90  # факти про сервіси (М4) переглядаємо раз на квартал
WARN=[]
ERR=[]
def err(f,m): ERR.append(f"{f}: {m}")
def opts_ok(f,eid,opts):
    if not isinstance(opts,list) or not 2<=len(opts)<=4: err(f,f"{eid}: options має бути 2–4"); return
    if sum(1 for o in opts if o.get('correct') is True)!=1: err(f,f"{eid}: рівно один correct=true")
    for o in opts:
        if not o.get('text') or not o.get('explain'): err(f,f"{eid}: кожен варіант потребує text і explain")
    lens=[len(o.get('text','')) for o in opts]
    c=[len(o['text']) for o in opts if o.get('correct')]
    if c and len(opts)>=3 and c[0]==max(lens) and c[0]>1.6*sorted(lens)[-2]: err(f,f"{eid}: правильна відповідь помітно довша за інші (підказує сама себе)")
def check_file(f):
    try: d=json.load(open(f,encoding='utf-8'))
    except Exception as e: err(f,f"не JSON: {e}"); return
    for k in ('id','module','day','title','track','content_version','exercises'):
        if k not in d: err(f,f"немає поля {k}")
    if not re.fullmatch(r'ai-m[1-6]-d[1-5]',d.get('id','')): err(f,"id дня має вигляд ai-mN-dK")
    ex=d.get('exercises',[])
    if not 7<=len(ex)<=12: err(f,f"вправ {len(ex)}, треба 7–12")
    mins=sum(e.get('minutes',0) for e in ex)
    if not 25<=mins<=36: err(f,f"сума minutes {mins}, треба 25–36")
    ids=set(); types=[]
    for i,e in enumerate(ex,1):
        eid=e.get('id','?'); types.append(e.get('type'))
        if eid!=f"{d.get('id')}-{i:02d}": err(f,f"{eid}: очікував id {d.get('id')}-{i:02d}")
        if eid in ids: err(f,f"{eid}: дубль id")
        ids.add(eid)
        for k in ('title','minutes','device'):
            if k not in e: err(f,f"{eid}: немає {k}")
        if not 1<=e.get('minutes',0)<=7: err(f,f"{eid}: minutes 1–7")
        if e.get('device') not in ('any','desktop'): err(f,f"{eid}: device any|desktop")
        t=e.get('type')
        if 'facts_checked' in e:
            fc=e['facts_checked']
            try:
                dt=datetime.date.fromisoformat(fc)
                if dt>datetime.date.today(): err(f,f"{eid}: facts_checked у майбутньому ({fc})")
                elif (datetime.date.today()-dt).days>STALE_DAYS: WARN.append(f"{f}: {eid}: факти перевірено {fc}, понад {STALE_DAYS} днів тому — переглянути")
            except (TypeError,ValueError): err(f,f"{eid}: facts_checked має бути датою РРРР-ММ-ДД")
        if t=='card':
            s=e.get('screens',[])
            if not 1<=len(s)<=5: err(f,f"{eid}: screens 1–5")
            for x in s:
                if len(x)>650: err(f,f"{eid}: екран довший за 650 знаків — розбий")
            q=e.get('question')
            if not q or not q.get('prompt'): err(f,f"{eid}: card потребує question.prompt")
            else: opts_ok(f,eid,q.get('options'))
        elif t=='choice':
            if not e.get('prompt'): err(f,f"{eid}: немає prompt")
            opts_ok(f,eid,e.get('options'))
            if 'sandbox' in e: err(f,f"{eid}: sandbox лише для SQL-треку")
        elif t=='prompt':
            for k in ('task','rubric','sample','hints','success'):
                if k not in e: err(f,f"{eid}: prompt потребує {k}")
            r=e.get('rubric',[])
            if not 3<=len(r)<=6: err(f,f"{eid}: rubric 3–6 критеріїв")
            if len(e.get('hints',[]))!=3: err(f,f"{eid}: hints рівно 3")
            if len(e.get('sample',''))<80: err(f,f"{eid}: sample надто короткий")
            if 'minChars' in e and not isinstance(e['minChars'],int): err(f,f"{eid}: minChars ціле")
            if 'context' in e and not (isinstance(e['context'],str) and 20<=len(e['context'])<=1500): err(f,f"{eid}: context — текст 20–1500 знаків")
            if 'forbidden' in e:
                fb=e['forbidden']
                if not (isinstance(fb,list) and 1<=len(fb)<=6): err(f,f"{eid}: forbidden — список 1–6 пунктів")
                else:
                    for x in fb:
                        if not isinstance(x,dict) or not isinstance(x.get('label'),str) or not x['label'].strip(): err(f,f"{eid}: forbidden — кожен пункт має label"); continue
                        for pt in x.get('patterns',[]):
                            try: re.compile(pt)
                            except re.error as ex: err(f,f"{eid}: forbidden «{x['label']}»: поганий шаблон {pt!r} ({ex})")
                        for pt in x.get('patterns',[]):
                            if re.search(pt,e.get('sample',''),re.I): err(f,f"{eid}: зразок (sample) сам порушує forbidden «{x['label']}» — шаблон {pt!r}")
            if 'saveAs' in e and not (isinstance(e['saveAs'],str) and 3<=len(e['saveAs'])<=80): err(f,f"{eid}: saveAs — назва 3–80 знаків")
        elif t=='milestone':
            if not e.get('screens') or not e.get('badge',{}).get('title') or not e.get('cta'): err(f,f"{eid}: milestone потребує screens, badge.title/text, cta")
        else: err(f,f"{eid}: невідомий type {t}")
    if types and types[0]!='card': err(f,"день починається з card")
    if types.count('prompt')<2 and 'milestone' not in types: err(f,"у дні мінімум 2 практики type=prompt")
    raw=open(f,encoding='utf-8').read()
    for bad in ('Маяк','Оберіг'):
        if bad in raw: err(f,f"заборонене слово {bad}")
    if re.search(r'[ыэъё]',raw): err(f,"російські літери ы/э/ъ/ё")
args=sys.argv[1:] or ['.']
files=[]
for a in args: files+= sorted(x for x in glob.glob(os.path.join(a,'**','*.json'),recursive=True) if not x.endswith('index.json')) if os.path.isdir(a) else [a]
for f in files: check_file(f)
for w in WARN: print("УВАГА:", w)
print("\n".join(ERR) if ERR else f"OK: {len(files)} файлів без помилок"); sys.exit(1 if ERR else 0)
