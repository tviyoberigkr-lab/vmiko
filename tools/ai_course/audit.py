import json,glob,re,sys,collections
files=sorted(glob.glob(sys.argv[1]+'/m*/day*.json'))
pos=collections.Counter(); longest=0; tot=0; gend=[]; quotes=[]
G=re.compile(r'\bти\s+(?:\w+\s+){0,2}?(\w{3,}(?:вся|в|ла|лась|вся))\b|\b(сам|сама|самому|самій|готовий|готова|впевнений|впевнена)\b',re.I)
for f in files:
  d=json.load(open(f))
  for e in d['exercises']:
    q=e.get('question') or (e if e['type']=='choice' else None)
    if q:
      o=q['options']; tot+=1
      i=[k for k,x in enumerate(o) if x['correct']][0]; pos[(len(o),i)]+=1
      L=[len(x['text']) for x in o]
      if L[i]==max(L) and L.count(max(L))==1: longest+=1
    txt=json.dumps(e,ensure_ascii=False)
    for s in (e.get('screens',[])+[e.get('task',''),e.get('success',''),e.get('prompt','')]+[x.get('explain','') for x in (q['options'] if q else [])]):
      for m in G.finditer(s): gend.append((e['id'],m.group(0)))
print('питань',tot,'правильна найдовша',longest); print('позиції (к-сть варіантів, індекс):',sorted(pos.items()))
print('підозри на рід:',len(gend))
for g in gend: print(' ',g)
