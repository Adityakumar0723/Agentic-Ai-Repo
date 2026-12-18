const express = require("express");
const testpilot = require("../services/testpilotService");

const router = express.Router();

router.post("/run", async (req, res) => {
  const { url } = req.body;
  if (!url) {
    const qUrl = req.query.url;
    if (!qUrl) return res.status(400).json({ error: "URL is required. Send { url: 'https://example.com' } in body or ?url= query param" });
    return runTest(qUrl, res);
  }
  return runTest(url, res);
});

router.get("/run", async (req, res) => {
  const { url } = req.query;
  if (!url) return res.status(400).json({ error: "Query param 'url' is required" });
  return runTest(url, res);
});

async function runTest(url, res) {
  try {
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      return res.status(400).json({ error: "URL must start with http:// or https://" });
    }

    const result = await Promise.race([
      testpilot.runTests(url),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 30000)),
    ]);

    const report = testpilot.getReport(result.id);
    res.json({
      id: result.id,
      status: result.status,
      url,
      summary: result.summary,
      previewUrl: `/api/testpilot/report/${result.id}`,
      pdfUrl: `/api/testpilot/pdf/${result.id}`,
      jsonUrl: `/api/testpilot/json/${result.id}`,
      testCases: report ? report.testCases : [],
    });
  } catch (err) {
    res.json({
      status: "error",
      url,
      error: err.message === "timeout" ? "Test timed out after 30 seconds" : err.message,
      testCases: [],
    });
  }
}

router.get("/report/:id", (req, res) => {
  const report = testpilot.getReport(req.params.id);
  if (!report) return res.status(404).json({ error: "Report not found" });

  const html = testpilot.generateHtml(report);
  res.setHeader("Content-Type", "text/html");
  res.send(html);
});

router.get("/pdf/:id", async (req, res) => {
  const report = testpilot.getReport(req.params.id);
  if (!report) return res.status(404).json({ error: "Report not found" });

  try {
    const { chromium } = require("playwright-core");
    const browser = await chromium.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });
    const page = await browser.newPage();
    const html = testpilot.generateHtml(report);
    await page.setContent(html, { waitUntil: "networkidle" });
    const pdf = await page.pdf({ format: "A4", printBackground: true, margin: { top: "20px", bottom: "20px", left: "20px", right: "20px" } });
    await browser.close();

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="testpilot-${report.id}.pdf"`);
    res.send(pdf);
  } catch (err) {
    res.status(500).json({ error: `PDF generation failed: ${err.message}` });
  }
});

router.get("/json/:id", (req, res) => {
  const report = testpilot.getReport(req.params.id);
  if (!report) return res.status(404).json({ error: "Report not found" });

  const { screenshot, ...rest } = report;
  res.json(rest);
});

router.get("/list", (req, res) => {
  const reports = testpilot.listReports();
  res.json({ count: reports.length, reports });
});

module.exports = router;
