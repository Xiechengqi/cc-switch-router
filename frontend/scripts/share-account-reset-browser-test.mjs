import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
const cycle = {
  streamIncarnation: "stream", sourceRef: "source", sourceEpoch: 1, bucketId: "shared_weekly",
  cycleId: "initial", cycleSequence: 1, cycleRevision: 2, eventId: "initial", basis: "derivedFromWindow",
  startsAtMs: Date.parse("2026-11-24T07:08:39Z"), endsAtMs: Date.parse("2026-12-01T07:08:39Z"),
  observedAtMs: Date.parse("2026-11-29T10:33:43.544Z"),
};
const capability = { support: "supported", syncStatus: "initializing", reason: "history_incomplete", minimumContractVersion: 8 };
const ownerEmail = "owner@example.com";
const share = {
  shareId: "review-share", configRevision: 5, shareName: "quota", capacityPoolId: "pool", ownerEmail,
  appType: "codex", bindings: {codex: "provider"}, support: {codex:true}, subdomain: "test--client",
  freeAccess: false, tokenLimit: -1, parallelLimit: -1, expiresAt: "2099-12-31T23:59:59Z", canManage:true, canEditSettings:true,
  supportedUserTokenPeriods: ["lifetime","day","week","sevenDays","calendarMonth","thirtyDays"],
  userGrants: Object.fromEntries([ownerEmail,"a@example.com"].map(email => [email,{
    email,role:email === ownerEmail ? "owner":"shareto",active:true,revision:1, policy:{tokenPeriod:"lifetime",parallelLimit:2,tokenLimit:100},
    accountResetCapability:capability,accountQuotaCycle:cycle,
  }])),
};
const coverage = "2026-11-28T03:52:39.827Z";
const bundle = await build({
  absWorkingDir: root, bundle: true, write: false, format:"iife", platform:"browser", jsx:"automatic",
  define:{"process.env.NODE_ENV":'"test"'}, stdin:{ resolveDir:root,loader:"tsx",contents:`
    import React from "react";
    import {createRoot} from "react-dom/client";
    import {LocaleProvider} from "@/components/i18n/locale-provider";
    import {ShareEditDialog} from "@/components/dashboard/share-edit-dialog";
    import {SharePage} from "@/components/share/share-page";
    const share = ${JSON.stringify(share)};
    createRoot(document.getElementById("root")).render(<LocaleProvider>{location.pathname === "/standalone"
      ? <SharePage/> : <ShareEditDialog share={share} onClose={()=>{}} onSaved={()=>{}}/>}</LocaleProvider>);
  `},
});
const server = createServer((req,res) => {
  res.setHeader("Content-Type",req.url === "/app.js" ? "application/javascript":"text/html");
  res.end(req.url === "/app.js" ? bundle.outputFiles[0].text : '<div id="root"></div><script src="/app.js"></script>');
});
await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.CHROME_BIN || "/usr/bin/google-chrome",headless:true,args:["--no-sandbox"]});
  for (const entry of ["dashboard","standalone"]) {
    const page = await browser.newPage();
    const errors = [];
    const reads = [];
    const quotaWrites = [];
    let online = false;
    page.on("pageerror",error => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem("tokenswitch_router_locale_v1","en");
      localStorage.setItem("tokenswitch_router_auth_v2", JSON.stringify({accessToken:"dashboard-token",expiresAt:"2099-01-01T00:00:00Z"}));
      sessionStorage.setItem("tokenswitch_share_api_token_v1","share-token");
      sessionStorage.setItem("tokenswitch_share_api_email_v1","owner@example.com");
    });
    await page.route(/\/(v1|share-api)\//,async route => {
      const req=route.request();
      const url=new URL(req.url());
      if (url.pathname.endsWith("/account-reset-details")) {
        reads.push([url.pathname,req.method(),req.headers().authorization,url.searchParams.get("expectedConfigRevision")]);
        if (!online) return route.fulfill({status:503, json:{message:"Server offline"}});
        return route.fulfill({json:{shareId:share.shareId,configRevision:5,accountQuotaCycle:cycle,
          accountResetCapability:capability,diagnostics:{coverageFromMs:Date.parse(coverage)},rows:[]}});
      }
      if (url.pathname.includes("account-reset-preview") || req.method() === "PATCH") quotaWrites.push(url.pathname);
      if (url.pathname.endsWith("/requested-model-blocks")) return route.fulfill({json:{shareId:share.shareId,revision:1,blockedModelsByApp:{}}});
      if (url.pathname === "/share-api/context") return route.fulfill({json:{subdomain:share.subdomain}});
      if (url.pathname === "/share-api/share") return route.fulfill({json:{share,auth:{authenticated:true,canManage:true,user:{email:ownerEmail}}}});
      return route.fulfill({json:{rows:[], items:[], logs:[]}});
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/${entry}`);
    await page.getByRole("row").filter({hasText:"a@example.com"}).getByRole("button",{name:"Edit",exact:true}).click();
    const dialog = page.getByRole("dialog").last();
    await dialog.getByText(/Cycle snapshot 2026-11-29T10:33:43.544Z/).waitFor();
    await dialog.getByRole("button",{name:"Retry", exact:true}).waitFor();
    const beforeRetry = reads.length;
    online = true;
    await dialog.getByRole("button",{name:"Retry", exact:true}).click();
    await dialog.getByText(new RegExp(coverage.replace(".","\\."))).waitFor();
    assert.equal(reads.length, beforeRetry + 1);
    await dialog.locator('button[aria-haspopup="listbox"]').filter({hasText:"Lifetime"}).click();
    const option=page.getByRole("option",{name:/Account reset cycle/i});
    await option.waitFor();
    assert.equal(await option.getAttribute("aria-disabled"),"true");
    assert.ok(reads.length > 0);
    for (const read of reads) assert.deepEqual(read,entry === "dashboard"
      ? ["/v1/shares/review-share/account-reset-details","GET","Bearer dashboard-token","5"]
      : ["/share-api/share/account-reset-details","GET","Bearer share-token","5"]);
    assert.deepEqual(quotaWrites,[]);
    assert.deepEqual(errors,[]);
    console.log(`PASS ${entry}: offline snapshot, read-only retry, six periods and disabled account cycle with exact coverage`);
    await page.close();
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
