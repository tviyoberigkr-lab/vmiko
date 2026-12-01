#!/usr/bin/env python3
"""
Наскрізна перевірка застосунку в headless Chrome (Playwright for Python).
Запуск:  python3 tools/smoke_browser.py   (потрібні: pip install playwright; Chrome/Chromium)
Перевіряє: старт PGlite у воркері, виконання SQL у браузері, перевірку на прихованих даних,
Parsons, вибір, автозбереження після перезавантаження, таймаут важкого запиту, офлайн через service worker,
прогрес і «Спробувати ще» при збої завантаження, відновлення пошкодженої IndexedDB, ?perf=1.
CoLaba Production
"""
import os, re, subprocess, sys, time, json, shutil
import logging
logging.getLogger("asyncio").setLevel(logging.CRITICAL)  # шум Playwright про скасовані «завислі» маршрути в тесті [10]

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8765
BASE = f"http://localhost:{PORT}/"
CHROME = os.environ.get("CHROME") or shutil.which("google-chrome") or shutil.which("chromium") or shutil.which("chromium-browser")
SHOTS = os.path.join(ROOT, "docs", "screenshots")

passed = failed = 0
def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1; print("  ok   " + name + (f"  ({detail})" if detail else ""))
    else:
        failed += 1; print("  FAIL " + name + (f"  -> {detail}" if detail else ""))

def main():
    os.makedirs(SHOTS, exist_ok=True)
    srv = subprocess.Popen(["node", os.path.join(ROOT, "tools", "serve.js"), str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    time.sleep(0.8)
    errors = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=CHROME, headless=True, args=["--no-sandbox"])
            ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True, locale="uk-UA")
            page = ctx.new_page()
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append(str(e)))

            print("\n[1] Старт і завантаження бази")
            t0 = time.time()
            page.goto(BASE)
            # прогрес у МБ видно під час першого завантаження (пункт 8 ДО_ВИПРАВЛЕННЯ)
            page.wait_for_function("(document.querySelector('[data-testid=db-status]')?.textContent || '').includes('МБ') || window.__vmikoDbInfo !== undefined", timeout=120000)
            ptxt = page.evaluate("document.querySelector('[data-testid=db-status]')?.textContent || ''")
            check("під час першого старту видно прогрес завантаження в МБ", "МБ" in ptxt and "з" in ptxt, ptxt)
            page.wait_for_function("window.__vmikoDbInfo !== undefined", timeout=120000)
            info = page.evaluate("window.__vmikoDbInfo")
            check("PGlite стартував у воркері і завантажив обидва набори", info["datasetVersion"] == "koshyk-1.0.0", json.dumps(info["timings"]))
            print(f"      (з відкриття сторінки до готовності бази: {time.time()-t0:.1f} с; persistent={info.get('persistent')}, fromCache={info.get('fromCache')})")
            sw = page.evaluate("window.__vmikoSw || null")
            check("перший старт: БД стартувала вже під контролем service worker (кожен байт — один раз)", bool(sw and sw["controlled"]), json.dumps(sw))
            page.evaluate("window.__vmikoDbInfo = undefined")
            t0 = time.time()
            page.reload()
            page.wait_for_function("window.__vmikoDbInfo !== undefined", timeout=120000)
            info2 = page.evaluate("window.__vmikoDbInfo")
            check("повторний запуск бере базу з IndexedDB (без повторного завантаження)", info2.get("fromCache") is True, json.dumps(info2["timings"]))
            print(f"      (повторний запуск: {time.time()-t0:.1f} с)")
            page.screenshot(path=os.path.join(SHOTS, "01_home.png"), full_page=False)
            page.goto(BASE + "?perf=1")
            page.wait_for_function("(document.querySelector('[data-testid=perf-panel]')?.textContent || '').includes('Час до')", timeout=120000)
            ptxt = page.locator("[data-testid=perf-panel]").inner_text()
            check("?perf=1 показує панель заміру (час до готовності, мережа, браузер)", "Разом з мережі" in ptxt and "Браузер:" in ptxt, ptxt.splitlines()[2] if len(ptxt.splitlines()) > 2 else ptxt)

            print("\n[2] SQL-задача: запуск і перевірка")
            page.goto(BASE + "#/ex/m1-d2-02")
            ed = page.locator("[data-testid=editor]")
            ed.fill("SELECT * FROM customers WHERE city = 'Львів'")
            page.click("[data-testid=run]")
            page.wait_for_selector("[data-testid=result]", timeout=20000)
            meta = page.locator(".rmeta").inner_text()
            check("SQL виконався в браузері, є таблиця результату", "рядк" in meta and "5 колон" in meta, meta)
            page.screenshot(path=os.path.join(SHOTS, "02_sql_run.png"), full_page=False)
            page.click("[data-testid=check]")
            page.wait_for_selector("[data-testid=verdict]", timeout=30000)
            v = page.locator("[data-testid=verdict]").inner_text()
            check("правильний запит зараховано (видимі + приховані дані)", "Правильно" in v, v[:120])
            check("з'явилась кнопка «Далі»", page.locator("[data-testid=next]").count() == 1)
            page.screenshot(path=os.path.join(SHOTS, "03_sql_passed.png"), full_page=True)

            print("\n[3] Неправильні відповіді")
            page.goto(BASE + "#/ex/m1-d2-04")
            page.locator("[data-testid=editor]").fill("SELECT order_id, order_date, total_uah FROM orders WHERE total_uah > 5000")
            page.click("[data-testid=check]")
            page.wait_for_selector("[data-testid=verdict]", timeout=30000)
            v = page.locator("[data-testid=verdict]").inner_text()
            check("запит без умови статусу не зараховано", "✗" in v, v[:120])
            page.locator("[data-testid=editor]").fill("SELECT * FROM customers WHERE city = Львів")
            page.click("[data-testid=run]")
            page.wait_for_selector(".result.err", timeout=20000)
            check("помилка «без лапок» пояснена українською", "лапки" in page.locator(".result.err").inner_text())

            print("\n[4] Автозбереження і повернення в ту саму точку")
            draft = "SELECT order_id, order_date, total_uah\nFROM orders\nWHERE total_uah > 5000 AND -- чернетка"
            page.locator("[data-testid=editor]").fill(draft)
            saved = page.evaluate("JSON.parse(localStorage.getItem('vmiko:progress')).exercises['m1-d2-04'].code")
            check("код записано в localStorage одразу після введення", saved == draft)
            page.goto(BASE)  # «закрили» і відкрили застосунок
            page.reload()
            page.wait_for_selector("[data-testid=continue]")
            href = page.locator("[data-testid=continue]").get_attribute("href")
            ctxline = page.locator(".ctx").inner_text()
            check("«Продовжити» веде на ту саму вправу", href == "#/ex/m1-d2-04", href)
            check("рядок контексту згадує збережений код", "код збережено" in ctxline, ctxline)
            page.click("[data-testid=continue]")
            page.wait_for_selector("[data-testid=editor]")
            page.wait_for_function("window.__vmikoDbInfo !== undefined", timeout=120000)
            check("редактор відновив текст після перезавантаження", page.locator("[data-testid=editor]").input_value() == draft)
            st = page.evaluate("JSON.parse(localStorage.getItem('vmiko:progress')).exercises['m1-d2-04'].status")
            check("статус вправи збережено (needs_retry після невдалої перевірки)", st == "needs_retry", st)
            page.screenshot(path=os.path.join(SHOTS, "04_restored.png"), full_page=False)

            print("\n[5] Підказки")
            page.click("[data-testid=hint]"); page.click("[data-testid=hint]")
            hint3 = page.locator("[data-testid=hint]")
            check("підказки 1–2 відкриті, 3 (ШІ) доступна після 2 спроб", page.locator(".hint").count() == 2)
            page.wait_for_selector("[data-testid=editor]")
            page.locator("[data-testid=editor]").fill("SELECT 1")
            page.click("[data-testid=check]"); page.wait_for_selector("[data-testid=verdict]")
            if page.locator("[data-testid=hint]").count():
                page.click("[data-testid=hint]")
            htxt = page.locator(".hints").inner_text()
            check("підказка 3 — авторський приклад на іншій таблиці (поки ШІ вимкнений)", "Підказка 3 (приклад)" in htxt and "на іншій таблиці" in htxt, htxt[-120:])

            print("\n[6] Parsons (збирання з блоків)")
            page.goto(BASE + "#/ex/m1-d1-06")
            for b in ["SELECT", "product_name, price_uah", "FROM products", "LIMIT 5"]:
                page.locator(".p-pool .blk", has_text=re.compile("^" + re.escape(b) + "$")).first.click()
            ans = page.locator("[data-testid=p-answer]").inner_text().replace("\n", " ")
            check("блоки зібрано у правильному порядку", ans.split() == "SELECT product_name, price_uah FROM products LIMIT 5".split(), ans)
            page.click("[data-testid=check]")
            page.wait_for_selector("[data-testid=verdict]", timeout=30000)
            check("Parsons зараховано виконанням зібраного запиту", "Правильно" in page.locator("[data-testid=verdict]").inner_text())
            page.screenshot(path=os.path.join(SHOTS, "05_parsons.png"), full_page=True)

            print("\n[7] Вибір і картка")
            page.goto(BASE + "#/ex/m1-d1-03")
            page.locator(".opt[data-i='1']").click(); page.click("[data-testid=check]")  # data-i — індекс у файлі; показ перемішано
            check("неправильний варіант показує пояснення", page.locator(".explain.wrong").count() == 1)
            page.locator(".opt[data-i='2']").click(); page.click("[data-testid=check]")
            check("правильний варіант зараховано", page.locator("[data-testid=done]").count() == 1)
            page.goto(BASE + "#/ex/m1-d1-01")
            for _ in range(4): page.click("[data-testid=screen-next]")
            page.locator(".opt[data-i='0']").click(); page.locator("[data-act=check-choice]").click()
            check("картка: 4 екрани + контрольне питання зараховано", page.locator("[data-testid=done]").count() == 1)
            page.goto(BASE)
            prog = page.locator(".pmeta").first.inner_text()
            check("прогрес дня видно на головній", prog.startswith("3 з 10"), prog)
            page.screenshot(path=os.path.join(SHOTS, "06_home_progress.png"), full_page=True)

            print("\n[7b] Нові дні М1 (3–12)")
            check("на головній 12 днів модуля", page.locator("section.day").count() == 12, str(page.locator("section.day").count()))
            page.goto(BASE + "#/ex/m1-d7-02")
            page.wait_for_function("window.__vmikoDbInfo !== undefined", timeout=120000)
            page.wait_for_function("document.querySelector('[data-testid=check]') && !document.querySelector('[data-testid=check]').disabled", timeout=60000)
            page.locator("[data-testid=editor]").fill("SELECT COUNT(delivery_date) FROM orders")
            page.click("[data-testid=check]"); page.wait_for_selector("[data-testid=verdict]", timeout=30000)
            check("день 7: COUNT(delivery_date) замість COUNT(*) не зараховано", "✗" in page.locator("[data-testid=verdict]").inner_text())
            page.locator("[data-testid=editor]").fill("SELECT COUNT(*) FROM orders")
            page.click("[data-testid=check]"); page.wait_for_selector("[data-testid=verdict]:has-text('Правильно')", timeout=30000)
            check("день 7: COUNT(*) зараховано на обох наборах", page.locator("[data-testid=done]").count() == 1)
            page.goto(BASE + "#/ex/m1-d11-03")
            page.click("[data-testid=run]"); page.wait_for_selector(".result.err", timeout=20000)
            check("день 11: помилка «псевдонім у WHERE» пояснена українською", "margin_uah" in page.locator(".result.err .pg-hint").inner_text())
            page.goto(BASE + "#/ex/m1-d10-06")
            check("день 10: мітка проєкту над заголовком", "питання 1 з 5" in page.locator("[data-testid=project]").inner_text())
            page.locator("[data-testid=editor]").fill("SELECT COUNT(*), SUM(total_uah) FROM orders WHERE status = 'delivered' AND order_date >= '2025-01-01' AND order_date < '2026-01-01'")
            page.click("[data-testid=check]"); page.wait_for_selector("[data-testid=verdict]", timeout=30000)
            check("день 10: чекпоінт проєкту (інший правильний запис) зараховано", "Правильно" in page.locator("[data-testid=verdict]").inner_text())
            page.screenshot(path=os.path.join(SHOTS, "07_project_checkpoint.png"), full_page=True)
            page.goto(BASE + "#/ex/m1-d4-09")
            for b in ["SELECT product_name, price_uah", "FROM products", "WHERE category = 'Кабелі та адаптери'", "ORDER BY price_uah", "LIMIT 10"]:
                page.locator(".p-pool .blk", has_text=re.compile("^" + re.escape(b) + "$")).first.click()
            page.click("[data-testid=check]"); page.wait_for_selector("[data-testid=verdict]", timeout=30000)
            check("день 4: Parsons з ORDER BY зараховано", "Правильно" in page.locator("[data-testid=verdict]").inner_text())
            page.goto(BASE + "#/ex/m1-d12-09")
            while page.locator("[data-testid=screen-next]").count(): page.click("[data-testid=screen-next]")  # кількість екранів задає контент
            check("день 12: підсумкова картка показує бейдж", "SQL-основи" in page.locator("[data-testid=badge]").inner_text())
            page.screenshot(path=os.path.join(SHOTS, "08_milestone.png"), full_page=True)
            page.click("[data-testid=complete]")
            check("день 12: підсумок модуля зараховано кнопкою", page.locator("[data-testid=done]").count() == 1)

            print("\n[8] Захист від зависання (важкий запит)")
            page.goto(BASE + "#/ex/m1-d1-08")
            page.wait_for_function("window.__vmikoDbInfo !== undefined", timeout=120000)  # goto(BASE) вище = повне перезавантаження
            page.locator("[data-testid=editor]").fill("SELECT count(*) FROM order_items a, order_items b")
            t1 = time.time()
            page.click("[data-testid=run]")
            page.wait_for_selector(".result.err", timeout=40000)
            msg = page.locator(".result.err").inner_text()
            check("запит зупинено за таймаутом, інтерфейс живий", "занадто довго" in msg, f"{time.time()-t1:.1f} с")
            page.wait_for_function("document.querySelector('[data-testid=run]') && !document.querySelector('[data-testid=run]').disabled", timeout=120000)
            page.locator("[data-testid=editor]").fill("SELECT count(*) FROM customers")
            page.click("[data-testid=run]")
            page.wait_for_selector("[data-testid=result]", timeout=30000)
            check("після перезапуску база знову працює", "1 рядок" in page.locator(".rmeta").inner_text())

            print("\n[9] Офлайн (service worker)")
            page.goto(BASE)
            page.wait_for_function("navigator.serviceWorker && navigator.serviceWorker.controller !== null", timeout=60000)
            # heavy-кеш наповнюється лише з реальних запитів воркера БД (без повторного завантаження в install)
            need = ["vendor/pglite/index.js", "vendor/pglite/pglite.wasm", "vendor/pglite/pglite.data", "vendor/pglite/initdb.wasm", "data/koshyk_visible.json?v=koshyk-1.0.0", "data/koshyk_hidden.json?v=koshyk-1.0.0"]
            miss = need
            for _ in range(60):
                keys = page.evaluate("async () => (await (await caches.open('heavy-pglite-0.5.17-koshyk-1.0.0')).keys()).map((r) => r.url)")
                miss = [u for u in need if not any(k.endswith("/" + u) for k in keys)]
                if not miss: break
                time.sleep(0.5)
            check("service worker закешував PGlite і датасети з першого старту", not miss, f"{len(keys)} файлів" if not miss else "немає: " + ", ".join(miss))

            ctx.set_offline(True)
            page.evaluate("window.__vmikoDbInfo = undefined")
            page.reload()
            page.wait_for_function("window.__vmikoDbInfo !== undefined", timeout=120000)
            page.goto(BASE + "#/ex/m1-d1-08")
            page.locator("[data-testid=editor]").fill("SELECT * FROM customers LIMIT 5")
            page.click("[data-testid=run]")
            page.wait_for_selector("[data-testid=result]", timeout=30000)
            check("без мережі застосунок відкрився і SQL виконується", "5 рядків" in page.locator(".rmeta").inner_text())
            ctx.set_offline(False)
            ctx.close()

            print("\n[10] Збій завантаження: автоперезапуски (≤2), далі «Спробувати ще»")
            ctx = browser.new_context(service_workers="block", locale="uk-UA")
            ctx.add_init_script("globalThis.__VMIKO_STALL_MS__ = { net: 3000, cpu: 60000 }")
            hold = []
            ctx.route("**/data/koshyk_visible.json*", lambda route: hold.append(route))  # запит «зависає» без відповіді
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            t1 = time.time()
            page.goto(BASE)
            page.wait_for_selector("[data-testid=db-retry]", timeout=120000)
            stxt = page.locator("[data-testid=db-status]").inner_text()
            check("після 3 спроб без прогресу — помилка з причиною і кнопкою «Спробувати ще»", "зупинилось" in stxt, f"{time.time()-t1:.0f} с; {len(hold)} запити датасету; {stxt[:80]}")
            check("рівно 3 спроби (1 + 2 автоперезапуски), не нескінченний цикл", len(hold) == 3, str(len(hold)))
            time.sleep(4)
            check("після помилки нових спроб немає", len(hold) == 3, str(len(hold)))
            ctx.unroute_all(behavior="ignoreErrors")  # зняти «зависання»; завислі запити старих воркерів уже не потрібні
            page.click("[data-testid=db-retry]")
            page.wait_for_function("window.__vmikoDbInfo !== undefined", timeout=120000)
            check("«Спробувати ще» запускає завантаження заново і база готова", page.evaluate("window.__vmikoDbInfo.datasetVersion") == "koshyk-1.0.0")
            ctx.close()

            print("\n[11] Пошкоджена база в IndexedDB і стара версія бази")
            ctx = browser.new_context(service_workers="block", locale="uk-UA")
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(BASE)
            page.wait_for_function("window.__vmikoDbInfo !== undefined", timeout=120000)
            page.close()
            page = ctx.new_page(); page.goto(BASE + "manifest.webmanifest")  # та сама адреса, але без запущеної бази
            page.evaluate("""() => new Promise((res) => { const r = indexedDB.open('/pglite/vmiko-koshyk-0.9.0'); r.onupgradeneeded = () => r.result.createObjectStore('x'); r.onsuccess = () => { r.result.close(); res(1); }; })""")
            cr = page.evaluate("""() => new Promise((res, rej) => { const r = indexedDB.open('/pglite/vmiko-koshyk-1.0.0'); r.onsuccess = () => { const d = r.result; const s = [...d.objectStoreNames][0];
                const tx = d.transaction(s, 'readwrite'); const os = tx.objectStore(s); const k = os.getAllKeys();
                k.onsuccess = () => { let n = 0; k.result.forEach((key, i) => { if (String(key).includes('base') && i % 3 == 0) { os.delete(key); n++; } }); tx.oncomplete = () => { d.close(); res({ total: k.result.length, deleted: n }); }; }; }; r.onerror = () => rej('idb'); })""")
            page.close()
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            t1 = time.time()
            page.goto(BASE)
            page.wait_for_function("window.__vmikoDbInfo !== undefined", timeout=120000)
            i1 = page.evaluate("window.__vmikoDbInfo")
            check("пошкоджену базу стерто і заново імпортовано в постійну (не в пам'ять)", i1["persistent"] is True and i1["recovered"] is True and i1["fromCache"] is False,
                  f"видалено {cr['deleted']} з {cr['total']} записів; {time.time()-t1:.1f} с; {i1['notes']}")
            check("стару базу vmiko-koshyk-0.9.0 видалено", "/pglite/vmiko-koshyk-0.9.0" in i1.get("removedOld", []), str(i1.get("removedOld")))
            page.evaluate("window.__vmikoDbInfo = undefined")
            t1 = time.time()
            page.reload()
            page.wait_for_function("window.__vmikoDbInfo !== undefined", timeout=120000)
            i2 = page.evaluate("window.__vmikoDbInfo")
            check("наступний старт знову швидкий — з IndexedDB", i2["fromCache"] is True and i2["persistent"] is True, f"{time.time()-t1:.1f} с; {json.dumps(i2['timings'])}")
            names = page.evaluate("async () => (await indexedDB.databases()).map((d) => d.name).filter((n) => n.startsWith('/pglite/vmiko-'))")
            check("на пристрої лишилась одна база vmiko-*", names == ["/pglite/vmiko-koshyk-1.0.0"], str(names))

            print("\n[12] Два треки: «Дата-аналітик» і «Спілкування з ШІ»")
            ctx = browser.new_context(viewport={"width": 390, "height": 844}, locale="uk-UA")
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(BASE)
            page.wait_for_selector("[data-testid=track-ai]")
            check("за замовчуванням активний трек «Дата-аналітик»", page.locator("[data-testid=track-sql]").get_attribute("aria-selected") == "true")
            page.click("[data-testid=track-ai]")
            n_ai = page.locator("section.day h2").count()
            first = page.locator("section.day h2").first.inner_text()
            check("трек ШІ: 30 днів, підпис «М1 · День 1»", n_ai == 30 and first.startswith("М1 · День 1"), f"{n_ai}; {first}")
            check("трек ШІ: статус бази не показується", page.locator("[data-testid=db-status]").inner_text().strip() == "")
            page.click("[data-testid=continue]")
            page.wait_for_selector("main.exercise")
            check("«Продовжити» в треку ШІ веде на ai-m1-d1-01", page.locator("main.exercise").get_attribute("data-ex") == "ai-m1-d1-01")
            check("позиція у вправі: «М1 · День 1 · 1 / 9»", page.locator(".ex-pos").inner_text().startswith("М1 · День 1 · 1 /"), page.locator(".ex-pos").inner_text())
            page.goto(BASE + "#/ex/ai-m1-d1-02")
            page.locator(".opt").first.click()
            page.goto(BASE + "#/")
            check("трек ШІ: «Продовжити» пам'ятає ai-m1-d1-02", "ai-m1-d1-02" in (page.locator("[data-testid=continue]").get_attribute("href") or ""))
            page.click("[data-testid=track-sql]")
            href = page.locator("[data-testid=continue]").get_attribute("href") or ""
            check("трек «Дата-аналітик»: своє «Продовжити» (m1-d1-01), прогрес ШІ туди не потрапляє", href.endswith("m1-d1-01") and page.locator("section.day").count() == 12, href)
            page.wait_for_function("window.__vmikoDbInfo !== undefined", timeout=120000)
            check("перехід у SQL-трек запускає базу", True)
            page.click("[data-testid=track-ai]")
            page.reload()
            page.wait_for_selector("[data-testid=track-ai]")
            check("вибір треку зберігається після перезавантаження", page.locator("[data-testid=track-ai]").get_attribute("aria-selected") == "true")
            page.goto(BASE + "#/ex/m1-d1-03")
            page.wait_for_selector("main.exercise")
            page.goto(BASE + "#/")
            check("відкриття SQL-вправи за посиланням перемикає трек", page.locator("[data-testid=track-sql]").get_attribute("aria-selected") == "true")
            page.screenshot(path=os.path.join(SHOTS, "09_tracks.png"), full_page=False)
            ctx2 = browser.new_context(viewport={"width": 390, "height": 844}, locale="uk-UA")
            pg2 = ctx2.new_page()
            pg2.goto(BASE); pg2.wait_for_selector("[data-testid=track-ai]")
            pg2.evaluate("localStorage.setItem('vmiko:track', 'ai')"); pg2.close()
            pg2 = ctx2.new_page(); pg2.on("pageerror", lambda e: errors.append(str(e)))
            pg2.goto(BASE); pg2.wait_for_selector("section.day"); pg2.wait_for_timeout(1500)
            check("старт у треку ШІ не вантажить базу", pg2.evaluate("window.__vmiko.state.dbStatus") == "idle", pg2.evaluate("window.__vmiko.state.dbStatus"))
            ctx2.close()
            browser.close()
    finally:
        srv.terminate()
    real_errors = [e for e in errors if "Failed to load resource" not in e and "ERR_INTERNET_DISCONNECTED" not in e]
    check("немає помилок JavaScript у консолі", not real_errors, "; ".join(real_errors[:5]))
    print(f"\nРезультат: {passed} пройдено, {failed} провалено. Скриншоти: {SHOTS}")
    sys.exit(1 if failed else 0)

if __name__ == "__main__":
    main()
