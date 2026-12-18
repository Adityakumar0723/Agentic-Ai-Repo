const { chromium } = require("playwright-core");

const _reports = new Map();
let _reportId = 0;

function genId() {
  return `tp_${Date.now()}_${++_reportId}`;
}

async function launchBrowser() {
  return chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });
}

async function runTests(url, options = {}) {
  const id = genId();
  const startTime = Date.now();
  const testCases = [];
  let screenshot = null;
  let browser;

  try {
    browser = await launchBrowser();
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      userAgent: "TestPilot/1.0 (Automated Website Tester)",
    });
    const page = await context.newPage();

    const consoleErrors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    const networkErrors = [];
    page.on("requestfailed", (req) => {
      networkErrors.push({ url: req.url(), error: req.failure()?.errorText || "unknown" });
    });

    // Test 1: Page Load
    let loadTime = 0;
    try {
      const loadStart = Date.now();
      const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
      loadTime = Date.now() - loadStart;
      const status = response ? response.status() : 0;
      testCases.push({
        name: "Page Load",
        status: status >= 200 && status < 400 ? "PASS" : "FAIL",
        details: `Status: ${status}, Load time: ${loadTime}ms`,
        duration: loadTime,
      });
    } catch (err) {
      testCases.push({
        name: "Page Load",
        status: "FAIL",
        details: `Error: ${err.message}`,
        duration: Date.now() - startTime,
      });
      _reports.set(id, buildReport(id, url, testCases, null, startTime));
      return { id, status: "error", message: "Page failed to load" };
    }

    // Test 2: Title Check
    try {
      const title = await page.title();
      testCases.push({
        name: "Title Check",
        status: title && title.trim().length > 0 ? "PASS" : "WARN",
        details: title ? `Title: "${title}"` : "No title found",
      });
    } catch (err) {
      testCases.push({ name: "Title Check", status: "FAIL", details: err.message });
    }

    // Test 3: Meta Tags
    try {
      const meta = await page.evaluate(() => {
        const desc = document.querySelector('meta[name="description"]');
        const viewport = document.querySelector('meta[name="viewport"]');
        const charset = document.querySelector('meta[charset]') || document.querySelector('meta[http-equiv="Content-Type"]');
        return {
          description: desc ? desc.getAttribute("content") : null,
          viewport: viewport ? viewport.getAttribute("content") : null,
          charset: !!charset,
        };
      });
      const issues = [];
      if (!meta.description) issues.push("missing description");
      if (!meta.viewport) issues.push("missing viewport");
      if (!meta.charset) issues.push("missing charset");
      testCases.push({
        name: "Meta Tags",
        status: issues.length === 0 ? "PASS" : issues.length <= 1 ? "WARN" : "FAIL",
        details: issues.length === 0 ? "All essential meta tags present" : `Issues: ${issues.join(", ")}`,
        meta,
      });
    } catch (err) {
      testCases.push({ name: "Meta Tags", status: "FAIL", details: err.message });
    }

    // Test 4: Broken Links
    try {
      const links = await page.evaluate(() => {
        return [...document.querySelectorAll("a[href]")]
          .map((a) => a.href)
          .filter((h) => h.startsWith("http"))
          .slice(0, 20);
      });
      testCases.push({
        name: "Links Found",
        status: links.length > 0 ? "PASS" : "WARN",
        details: `${links.length} links detected on page`,
        linkCount: links.length,
      });
    } catch (err) {
      testCases.push({ name: "Links Found", status: "FAIL", details: err.message });
    }

    // Test 5: Images Check
    try {
      const imgData = await page.evaluate(() => {
        const imgs = [...document.querySelectorAll("img")];
        const withAlt = imgs.filter((i) => i.alt && i.alt.trim().length > 0);
        const withSrc = imgs.filter((i) => i.src && i.src.trim().length > 0);
        return { total: imgs.length, withAlt: withAlt.length, withSrc: withSrc.length };
      });
      const altPercent = imgData.total > 0 ? Math.round((imgData.withAlt / imgData.total) * 100) : 100;
      testCases.push({
        name: "Images & Alt Text",
        status: altPercent >= 80 ? "PASS" : altPercent >= 50 ? "WARN" : "FAIL",
        details: `${imgData.total} images, ${imgData.withAlt} with alt text (${altPercent}%)`,
        imgData,
      });
    } catch (err) {
      testCases.push({ name: "Images & Alt Text", status: "FAIL", details: err.message });
    }

    // Test 6: Performance Metrics
    try {
      const perf = await page.evaluate(() => {
        const timing = performance.timing;
        return {
          domReady: timing.domContentLoadedEventEnd - timing.navigationStart,
          fullLoad: timing.loadEventEnd - timing.navigationStart,
          ttfb: timing.responseStart - timing.navigationStart,
        };
      });
      testCases.push({
        name: "Performance",
        status: perf.fullLoad < 3000 ? "PASS" : perf.fullLoad < 6000 ? "WARN" : "FAIL",
        details: `TTFB: ${perf.ttfb}ms, DOM Ready: ${perf.domReady}ms, Full Load: ${perf.fullLoad}ms`,
        perf,
      });
    } catch (err) {
      testCases.push({ name: "Performance", status: "WARN", details: `Could not measure: ${err.message}` });
    }

    // Test 7: Console Errors
    testCases.push({
      name: "Console Errors",
      status: consoleErrors.length === 0 ? "PASS" : "WARN",
      details: consoleErrors.length === 0 ? "No console errors" : `${consoleErrors.length} errors found`,
      errors: consoleErrors.slice(0, 10),
    });

    // Test 8: Network Errors
    testCases.push({
      name: "Network Errors",
      status: networkErrors.length === 0 ? "PASS" : "WARN",
      details: networkErrors.length === 0 ? "No failed requests" : `${networkErrors.length} failed requests`,
      errors: networkErrors.slice(0, 10),
    });

    // Test 9: Mobile Responsive
    try {
      await page.setViewportSize({ width: 375, height: 667 });
      await page.waitForTimeout(500);
      const mobileOverflow = await page.evaluate(() => {
        return document.documentElement.scrollWidth > document.documentElement.clientWidth;
      });
      testCases.push({
        name: "Mobile Responsive",
        status: !mobileOverflow ? "PASS" : "FAIL",
        details: !mobileOverflow ? "No horizontal overflow on mobile" : "Horizontal overflow detected on mobile viewport",
      });
      await page.setViewportSize({ width: 1280, height: 720 });
    } catch (err) {
      testCases.push({ name: "Mobile Responsive", status: "WARN", details: err.message });
    }

    // Test 10: HTTPS Check
    testCases.push({
      name: "HTTPS",
      status: url.startsWith("https://") ? "PASS" : "FAIL",
      details: url.startsWith("https://") ? "Site uses HTTPS" : "Site does not use HTTPS",
    });

    // Test 11: Heading Structure
    try {
      const headings = await page.evaluate(() => {
        const h = {};
        for (let i = 1; i <= 6; i++) {
          const els = document.querySelectorAll(`h${i}`);
          if (els.length > 0) h[`h${i}`] = els.length;
        }
        return h;
      });
      const hasH1 = (headings.h1 || 0) > 0;
      testCases.push({
        name: "Heading Structure",
        status: hasH1 ? "PASS" : "WARN",
        details: hasH1 ? `H1 present. Structure: ${JSON.stringify(headings)}` : `No H1 tag found. Headings: ${JSON.stringify(headings)}`,
        headings,
      });
    } catch (err) {
      testCases.push({ name: "Heading Structure", status: "WARN", details: err.message });
    }

    // Test 12: Forms Check
    try {
      const forms = await page.evaluate(() => {
        const f = document.querySelectorAll("form");
        return {
          count: f.length,
          withAction: [...f].filter((form) => form.action).length,
        };
      });
      testCases.push({
        name: "Forms",
        status: "INFO",
        details: forms.count > 0 ? `${forms.count} forms found, ${forms.withAction} with action` : "No forms detected",
        forms,
      });
    } catch (err) {
      testCases.push({ name: "Forms", status: "WARN", details: err.message });
    }

    // Screenshot
    try {
      const buf = await page.screenshot({ fullPage: false, type: "png" });
      screenshot = buf.toString("base64");
    } catch (_) {}

    await context.close();
  } catch (err) {
    testCases.push({ name: "Browser Error", status: "FAIL", details: err.message });
  } finally {
    if (browser) await browser.close().catch(() => {});
  }

  const report = buildReport(id, url, testCases, screenshot, startTime);
  _reports.set(id, report);

  if (_reports.size > 100) {
    const oldest = _reports.keys().next().value;
    _reports.delete(oldest);
  }

  return { id, status: "complete", summary: report.summary };
}

function buildReport(id, url, testCases, screenshot, startTime) {
  const passed = testCases.filter((t) => t.status === "PASS").length;
  const failed = testCases.filter((t) => t.status === "FAIL").length;
  const warnings = testCases.filter((t) => t.status === "WARN").length;
  const total = testCases.length;
  const score = total > 0 ? Math.round((passed / total) * 100) : 0;

  return {
    id,
    url,
    testedAt: new Date().toISOString(),
    duration: Date.now() - startTime,
    summary: { total, passed, failed, warnings, score },
    testCases,
    screenshot,
  };
}

function getReport(id) {
  return _reports.get(id) || null;
}

function listReports() {
  return [..._reports.values()].map((r) => ({
    id: r.id,
    url: r.url,
    testedAt: r.testedAt,
    summary: r.summary,
  }));
}

function generateHtml(report) {
  const statusIcon = (s) => s === "PASS" ? "✅" : s === "FAIL" ? "❌" : s === "WARN" ? "⚠️" : "ℹ️";
  const statusColor = (s) => s === "PASS" ? "#22c55e" : s === "FAIL" ? "#ef4444" : s === "WARN" ? "#f59e0b" : "#3b82f6";

  const rows = report.testCases.map((tc) => `
    <tr>
      <td style="padding:10px;border-bottom:1px solid #e5e7eb;">${statusIcon(tc.status)}</td>
      <td style="padding:10px;border-bottom:1px solid #e5e7eb;font-weight:600;">${tc.name}</td>
      <td style="padding:10px;border-bottom:1px solid #e5e7eb;">
        <span style="background:${statusColor(tc.status)};color:#fff;padding:2px 10px;border-radius:12px;font-size:12px;">${tc.status}</span>
      </td>
      <td style="padding:10px;border-bottom:1px solid #e5e7eb;color:#6b7280;font-size:13px;">${tc.details}</td>
    </tr>`).join("");

  const screenshotHtml = report.screenshot
    ? `<h2 style="margin-top:30px;">Screenshot</h2><img src="data:image/png;base64,${report.screenshot}" style="max-width:100%;border:1px solid #e5e7eb;border-radius:8px;" />`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>TestPilot Report — ${report.url}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; margin:0; padding:20px; background:#f9fafb; color:#111827; }
    .container { max-width:900px; margin:0 auto; }
    .header { background:linear-gradient(135deg,#1e3a5f,#2563eb); color:#fff; padding:30px; border-radius:12px; margin-bottom:24px; }
    .header h1 { margin:0 0 8px; font-size:24px; }
    .header p { margin:0; opacity:0.85; font-size:14px; }
    .score-box { display:inline-flex; align-items:center; gap:16px; background:rgba(255,255,255,0.15); padding:12px 20px; border-radius:8px; margin-top:16px; }
    .score-num { font-size:36px; font-weight:700; }
    .stats { display:flex; gap:8px; flex-wrap:wrap; }
    .stat { padding:4px 12px; border-radius:16px; font-size:13px; font-weight:600; }
    table { width:100%; border-collapse:collapse; background:#fff; border-radius:8px; overflow:hidden; box-shadow:0 1px 3px rgba(0,0,0,0.1); }
    th { background:#f3f4f6; padding:12px 10px; text-align:left; font-size:13px; color:#6b7280; text-transform:uppercase; letter-spacing:0.5px; }
    .footer { text-align:center; margin-top:30px; color:#9ca3af; font-size:12px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>🧪 TestPilot Report</h1>
      <p>${report.url}</p>
      <p style="font-size:12px;margin-top:4px;">Tested: ${report.testedAt} | Duration: ${report.duration}ms</p>
      <div class="score-box">
        <span class="score-num">${report.summary.score}%</span>
        <div class="stats">
          <span class="stat" style="background:#22c55e;color:#fff;">✅ ${report.summary.passed} Passed</span>
          <span class="stat" style="background:#ef4444;color:#fff;">❌ ${report.summary.failed} Failed</span>
          <span class="stat" style="background:#f59e0b;color:#fff;">⚠️ ${report.summary.warnings} Warnings</span>
        </div>
      </div>
    </div>
    <table>
      <thead><tr><th></th><th>Test Case</th><th>Status</th><th>Details</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${screenshotHtml}
    <div class="footer">Generated by TestPilot Agent — Agentic AI</div>
  </div>
</body>
</html>`;
}

module.exports = { runTests, getReport, listReports, generateHtml };
