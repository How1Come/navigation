"""Run with python nav/tests/visitor_flow.py after installing Playwright and Chromium."""
import json
import os
import shutil
import threading
import unittest
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
CATEGORIES = [{"id": "tools", "label": "工具", "icon": "fas fa-tools"}]
SITES = [{"id": "sample", "name": "Sample", "description": "A test bookmark",
          "url": "https://example.org/", "imageUrl": "images/image1.jpg",
          "isRestricted": False, "category": "tools"}]


class SilentHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class VisitorFlow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SilentHandler, directory=str(ROOT)))
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.server.server_port}/nav/"
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or shutil.which("chromium"))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        self.context = self.browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.writes = []
        self.catalog = {"sites": SITES, "categories": CATEGORIES, "revision": 0}
        self.write_error = None
        self.lose_ack = False
        self.page.route("**/*", self.route)
        self.page.on("dialog", lambda dialog: dialog.accept())

    def route(self, route):
        req = route.request
        if not req.url.startswith(self.url + "api/"):
            if req.url.startswith(self.url):
                return route.continue_()
            return route.abort()
        path = req.url.rsplit("/", 1)[-1]
        status, data = 200, {}
        if path == "visit":
            if req.post_data_json["password"] == "test visitor":
                data = {"token": "visitor-fixture"}
            else:
                status = 401
        elif path == "auth":
            if req.post_data_json["password"] == "test editor":
                data = {"token": "admin-fixture"}
            else:
                status = 401
        elif path == "sites" and req.method == "GET":
            data = self.catalog
        elif path == "sites":
            self.writes.append(req.post_data_json)
            if self.write_error:
                status = self.write_error
            elif req.post_data_json["revision"] != self.catalog["revision"]:
                status = 409
            else:
                self.catalog = {**req.post_data_json, "revision": self.catalog["revision"] + 1}
                data = {"revision": self.catalog["revision"]}
                if self.lose_ack:
                    self.lose_ack = False
                    return route.abort()
        route.fulfill(status=status, content_type="application/json", body=json.dumps(data))

    def unlock(self):
        self.page.goto(self.url)
        self.page.locator("#passwordInput").fill("test visitor")
        self.page.locator("#passwordInput").press("Enter")
        expect(self.page.locator("#sitesContainer h2")).to_have_text("Sample")

    def test_full_opening_matches_saved_theme_and_waits_for_download(self):
        self.page.emulate_media(reduced_motion="no-preference")
        self.page.add_init_script("""
            localStorage.setItem('nav-theme', 'hutao');
            Math.random = () => 0.9;
        """)
        pending = []
        self.page.route("**/bg_video/*.mp4*", lambda route: pending.append(route))
        with self.page.expect_request("**/bg_video/hutao.mp4?v=2"):
            self.page.goto(self.url, wait_until="domcontentloaded")
        expect(self.page.locator("#openingStatus")).to_contain_text("正在载入片头")
        expect(self.page.locator("#passwordInput")).to_be_hidden()
        video = self.page.locator("#introVideo")
        self.assertIsNone(video.get_attribute("src"))
        self.assertEqual(len(pending), 1)
        pending[0].continue_()
        self.page.wait_for_function("document.querySelector('#introVideo').currentTime > 0", timeout=20000)
        self.assertEqual(video.evaluate("v => v.videoWidth"), 1920)
        self.assertEqual(video.evaluate("async v => (await (await fetch(v.src)).blob()).size"),
                         (ROOT / "nav/bg_video/hutao.mp4").stat().st_size)
        expect(self.page.locator("#opening")).to_have_class("opening is-playing")
        expect(self.page.locator("#passwordInput")).to_be_hidden()
        video.evaluate("v => v.currentTime = v.duration - 0.2")
        expect(self.page.locator("#passwordInput")).to_be_focused()
        expect(self.page.locator("html")).to_have_attribute("data-theme", "hutao")
        self.assertIsNone(video.get_attribute("src"))

    def test_reduced_motion_mobile_menu_and_admin(self):
        self.unlock()
        menu = self.page.locator("#sidebarIcon")
        menu.click()
        expect(menu).to_have_attribute("aria-expanded", "true")
        self.page.locator("#loginToggle").click()
        self.page.locator("#username").fill("editor")
        self.page.locator("#password").fill("bad")
        self.page.locator("#password").press("Enter")
        expect(self.page.locator("#loginError")).to_have_text("用户名或密码不正确。")
        expect(self.page.locator("#adminModal")).to_be_hidden()
        self.page.locator("#password").fill("test editor")
        self.page.locator("#password").press("Enter")
        expect(self.page.locator("#adminModal")).to_be_visible()
        self.assertEqual(self.writes, [])
        self.page.locator("#exitAdminBtn").click()
        expect(self.page.locator("#adminModal")).to_be_hidden()
        expect(self.page.locator("#sitesContainer h2")).to_have_text("Sample")

    def test_failed_save_keeps_draft_and_conflict_requires_reload(self):
        self.unlock()
        self.page.locator("#sidebarIcon").click()
        self.page.locator("#loginToggle").click()
        self.page.locator("#username").fill("editor")
        self.page.locator("#password").fill("test editor")
        self.page.locator("#password").press("Enter")
        self.page.locator("#siteUrl").fill("https://example.org/new")
        self.page.locator("#siteName").fill("My draft")
        self.page.locator("#siteDescription").fill("Draft description")
        for status in (503, 409):
            self.write_error = status
            self.page.locator("#addLinkBtn").click()
            expect(self.page.locator("#reloadCatalogBtn")).to_be_visible()
            expect(self.page.locator("#siteName")).to_have_value("My draft")
            self.assertEqual(len(self.catalog["sites"]), 1)
        self.catalog = {**self.catalog, "revision": 2}
        self.page.locator("#reloadCatalogBtn").click()
        expect(self.page.locator("#reloadCatalogBtn")).to_be_hidden()
        self.write_error = None
        self.page.locator("#addLinkBtn").click()
        expect(self.page.locator("#editorStatus")).to_have_text("网站已添加。")
        self.assertEqual(self.writes[-1]["revision"], 2)
        expect(self.page.locator("#siteName")).to_be_empty()

    def open_editor(self, page):
        page.goto(self.url)
        page.locator("#passwordInput").fill("test visitor")
        page.locator("#passwordInput").press("Enter")
        page.locator("#sidebarIcon").click()
        page.locator("#loginToggle").click()
        page.locator("#username").fill("editor")
        page.locator("#password").fill("test editor")
        page.locator("#password").press("Enter")
        expect(page.locator("#adminModal")).to_be_visible()

    def test_special_images_fit_the_existing_cover_frame(self):
        self.catalog["sites"] = []
        sizes = {"portrait": (120, 400), "panorama": (500, 90)}

        def serve_cover(route):
            width, height = sizes[Path(route.request.url).stem]
            route.fulfill(content_type="image/svg+xml", body=
                f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}"></svg>')

        for shape in sizes:
            url = self.url + shape + ".svg"
            self.page.route(url, serve_cover)
            self.catalog["sites"].append(dict(SITES[0], id=shape, specialImageUrl=url))
        self.catalog["sites"].append(dict(SITES[0], id="broken", specialImageUrl="missing.png"))
        self.open_editor(self.page)
        self.page.locator(".admin-controls__toggle").click()
        self.page.locator("#adminModal .close-btn").click()
        for width in (390, 1440):
            self.page.set_viewport_size({"width": width, "height": 900})
            frames = []
            for card_id in ("portrait", "panorama", "broken"):
                frame = self.page.locator(f'[data-id="{card_id}"] .box-image')
                img = frame.locator("img")
                img.scroll_into_view_if_needed()
                if card_id == "broken":
                    expect(img).to_have_attribute("src", self.url + SITES[0]["imageUrl"])
                    self.assertFalse(frame.evaluate("e => e.classList.contains('special-cover')"))
                else:
                    expect(img).to_have_attribute("src", self.url + card_id + ".svg")
                    img.evaluate("i => i.decode()")
                    img.hover()
                    expect(img).to_have_css("object-fit", "contain")
                    expect(img).to_have_css("transform", "none")
                    expect(img).to_have_css("padding", "0px")
                box = frame.bounding_box()
                frames.append((round(box["width"]), round(box["height"])))
            self.assertEqual(len(set(frames)), 1, frames)

    def test_hidden_content_glass_and_video_lifecycle(self):
        self.page.route("**/bg_video/*.mp4", lambda route: route.fulfill(status=204))
        self.open_editor(self.page)
        body = self.page.locator("body")
        video = self.page.locator("#bgVideo")
        self.page.locator("#toggleWarnBtn").click()
        self.assertTrue(body.evaluate("e => e.classList.contains('special-visuals')"))
        expect(video).to_have_count(0)  # reduced motion uses the theme poster
        self.page.emulate_media(reduced_motion="no-preference")
        expect(video).to_have_count(1)
        theme = self.page.locator("html").get_attribute("data-theme")
        expect(video).to_have_attribute("src", f"bg_video/{theme}.mp4")
        self.assertEqual(self.page.locator(".directory-toolbar").evaluate(
            "e => getComputedStyle(e, '::before').content"), "none")
        self.page.locator(".admin-controls__toggle").click()
        self.page.locator("#toggleWarnBtn").click()
        expect(video).to_have_count(1)
        self.page.locator(".admin-controls__toggle").click()
        expect(video).to_have_count(0)
        self.assertFalse(body.evaluate("e => e.classList.contains('special-visuals')"))
        self.page.locator("#toggleWarnBtn").click()
        self.page.locator("#exitAdminBtn").click()
        expect(video).to_have_count(0)
        self.assertFalse(body.evaluate("e => e.classList.contains('special-visuals')"))

    def test_theme_follows_opening_until_user_selects_a_theme(self):
        self.page.add_init_script("Math.random = () => 0.1")
        self.page.goto(self.url)
        root = self.page.locator("html")
        expect(root).to_have_attribute("data-theme", "hutao")
        self.page.locator(".gate-switch").click()
        expect(root).to_have_attribute("data-theme", "raiden")
        self.unlock()  # navigation opens a fresh document
        expect(root).to_have_attribute("data-theme", "raiden")
        self.page.locator("#sidebarIcon").click()
        self.page.locator("#directory [data-theme-switch]").click()
        expect(root).to_have_attribute("data-theme", "hutao")
        banner = self.page.locator(".directory-toolbar").evaluate(
            "e => getComputedStyle(e, '::before').backgroundImage")
        self.assertIn("hutao.webp", banner)

    def test_visual_icon_picker_saves_and_resets(self):
        self.open_editor(self.page)
        self.page.locator("#addCategoryBtn").click()
        self.page.locator("#newCategoryName").fill("Community")
        self.page.locator(".icon-picker summary").click()
        self.page.locator(".icon-next").click()
        expect(self.page.locator(".icon-count")).to_contain_text("2 /")
        self.page.locator(".icon-style").select_option("fab")
        self.page.locator(".icon-query").fill("github")
        choice = self.page.locator('[data-value="fab fa-github"]')
        expect(choice).to_be_visible()
        choice.click()
        expect(self.page.locator(".icon-picker summary i")).to_have_class("fab fa-github")
        self.page.locator("#confirmCategoryBtn").click()
        expect(self.page.locator("#categoryForm")).to_be_hidden()
        self.assertEqual(self.writes[-1]["categories"][-1]["icon"], "fab fa-github")
        self.page.locator("#addCategoryBtn").click()
        expect(self.page.locator(".icon-picker summary i")).to_have_class("fas fa-folder")
        expect(self.page.locator("#newCategoryIcon")).to_have_value("fas fa-folder")

    def test_add_uses_loadable_cover_from_linked_page(self):
        self.open_editor(self.page)
        cover = "https://images.example.org/page-cover.svg"
        self.page.route("**/api/cover", lambda r: r.fulfill(json={
            "images": ["https://images.example.org/missing.jpg", cover]
        }))
        self.page.route(cover, lambda r: r.fulfill(content_type="image/svg+xml", body=
            '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"></svg>'))
        self.page.locator("#siteUrl").fill("https://example.org/story")
        self.page.locator("#siteName").fill("Story")
        self.page.locator("#siteDescription").fill("Story preview")
        expect(self.page.locator("#siteImage")).to_have_value(cover)
        expect(self.page.locator("#siteSpecialImage")).to_be_empty()
        self.page.locator("#addLinkBtn").click()
        expect(self.page.locator("#editorStatus")).to_have_text("网站已添加。")
        self.assertEqual(self.writes[-1]["sites"][-1]["imageUrl"], cover)

    def test_two_editors_merge_changes_and_resolve_shared_field(self):
        second = self.context.new_page()
        second.route("**/*", self.route)
        for page in (self.page, second):
            self.open_editor(page)
            page.locator('[data-tab="edit"]').click()
            page.locator("#editSiteSelect").select_option("sample")
        self.page.locator("#editSiteUrl").fill("https://example.net/new")
        self.page.locator("#editIsRestricted").check()
        self.page.locator("#editSiteName").fill("Remote version")
        second.locator("#editSiteDescription").fill("From the second editor")
        second.locator("#editSiteName").fill("Local version")
        self.page.locator("#updateLinkBtn").click()
        expect(self.page.locator("#editorStatus")).to_have_text("网站已更新。")
        second.locator("#updateLinkBtn").click()
        second.locator("#reloadCatalogBtn").click()
        expect(second.locator("#editSiteUrl")).to_have_value("https://example.net/new")
        expect(second.locator("#editIsRestricted")).to_be_checked()
        expect(second.locator("#editSiteDescription")).to_have_value("From the second editor")
        expect(second.locator("#editConflicts")).to_contain_text("Remote version")
        n = len(self.writes)
        second.locator("#updateLinkBtn").click()
        self.assertEqual(len(self.writes), n)
        second.locator("#editConflicts").get_by_role("button", name="保留我的修改").click()
        second.locator("#updateLinkBtn").click()
        expect(second.locator("#editorStatus")).to_have_text("网站已更新。")
        site = self.catalog["sites"][0]
        self.assertEqual(site["name"], "Local version")
        self.assertEqual(site["description"], "From the second editor")
        self.assertEqual(site["url"], "https://example.net/new")
        self.assertTrue(site["isRestricted"])

    def test_lost_create_ack_is_reconciled_for_sites_and_categories(self):
        self.open_editor(self.page)
        self.page.locator("#siteName").fill("New bookmark")
        self.page.locator("#siteUrl").fill("https://example.org/new")
        self.page.locator("#siteDescription").fill("A description")
        self.lose_ack = True
        self.page.locator("#addLinkBtn").click()
        expect(self.page.locator("#reloadCatalogBtn")).to_be_visible()
        self.page.locator("#addLinkBtn").click()
        expect(self.page.locator("#editorStatus")).to_contain_text("重新加载")
        self.assertEqual(self.writes[-1]["sites"][-1]["id"], self.writes[-2]["sites"][-1]["id"])
        self.page.locator("#reloadCatalogBtn").click()
        expect(self.page.locator("#siteName")).to_be_empty()
        self.assertEqual([site["name"] for site in self.catalog["sites"]].count("New bookmark"), 1)

        self.page.locator("#addCategoryBtn").click()
        self.page.locator("#newCategoryName").fill("我的分类")
        self.lose_ack = True
        self.page.locator("#confirmCategoryBtn").click()
        expect(self.page.locator("#reloadCatalogBtn")).to_be_visible()
        self.page.locator("#reloadCatalogBtn").click()
        expect(self.page.locator("#categoryForm")).to_be_hidden()
        expect(self.page.locator("#siteCategory option:checked")).to_have_text("我的分类")
        self.assertEqual([c["label"] for c in self.catalog["categories"]].count("我的分类"), 1)

    def test_deleted_edit_and_divergent_create_keep_drafts(self):
        self.open_editor(self.page)
        self.page.locator('[data-tab="edit"]').click()
        self.page.locator("#editSiteSelect").select_option("sample")
        self.page.locator("#editSiteName").fill("Keep this draft")
        self.catalog = {**self.catalog, "sites": [], "revision": 1}
        self.page.locator("#updateLinkBtn").click()
        self.page.locator("#reloadCatalogBtn").click()
        expect(self.page.locator("#editConflicts")).to_contain_text("删除")
        expect(self.page.locator("#editSiteName")).to_have_value("Keep this draft")
        n = len(self.writes)
        self.page.locator("#updateLinkBtn").click()
        self.assertEqual(len(self.writes), n)

        self.page.locator('[data-tab="add"]').click()
        self.page.locator("#siteName").fill("My name")
        self.page.locator("#siteUrl").fill("https://example.net/")
        self.page.locator("#siteDescription").fill("My description")
        self.lose_ack = True
        self.page.locator("#addLinkBtn").click()
        expect(self.page.locator("#reloadCatalogBtn")).to_be_visible()
        self.catalog["sites"][0]["name"] = "Server name"
        self.catalog["revision"] += 1
        self.page.locator("#reloadCatalogBtn").click()
        expect(self.page.locator("#addSiteForm .create-recovery")).to_contain_text("Server name")
        expect(self.page.locator("#siteName")).to_have_value("My name")
        self.page.locator("#addLinkBtn").click()
        self.assertEqual(len(self.writes), n + 1)
        self.page.locator("#accept-sites").click()
        expect(self.page.locator("#siteName")).to_be_empty()
        self.assertEqual(len(self.catalog["sites"]), 1)

    def test_video_skip_and_playback_failure(self):
        self.page.emulate_media(reduced_motion="no-preference")
        self.page.add_init_script("HTMLMediaElement.prototype.play = async function () {};")
        self.page.goto(self.url)
        self.page.locator("#skipIntro").click()
        expect(self.page.locator("#passwordInput")).to_be_focused()
        self.page.reload()
        expect(self.page.locator("#opening")).to_be_visible()
        self.page.locator("#introVideo").dispatch_event("error")
        expect(self.page.locator("#passwordInput")).to_be_focused()

    def test_desktop_folding_and_keyboard_search(self):
        self.page.set_viewport_size({"width": 1280, "height": 900})
        self.unlock()
        for button, region in [("#foldHeaderBtn", ".site-header"), ("#foldSidebarBtn", "#sidebar")]:
            self.page.locator(button).click()
            expect(self.page.locator(region)).to_be_hidden()
            self.page.locator(button).click()
            expect(self.page.locator(region)).to_be_visible()
        self.page.keyboard.press("/")
        expect(self.page.locator("#siteSearch")).to_be_focused()

    def test_search_and_authoritative_empty_catalog(self):
        self.unlock()
        self.page.locator("#siteSearch").fill("absent")
        expect(self.page.locator("#catalogEmpty")).to_be_visible()
        self.page.locator("#siteSearch").fill("sample")
        expect(self.page.locator("#sitesContainer h2")).to_have_text("Sample")
        self.catalog = {"sites": [], "categories": CATEGORIES, "revision": 1}
        self.page.reload()
        self.page.locator("#passwordInput").fill("test visitor")
        self.page.locator("#passwordInput").press("Enter")
        expect(self.page.locator("#catalogEmpty")).to_be_visible()
        expect(self.page.locator("#sitesContainer h2")).to_have_count(0)


if __name__ == "__main__":
    unittest.main()
