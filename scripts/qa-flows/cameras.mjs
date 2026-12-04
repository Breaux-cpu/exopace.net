/** /cameras/ is the in-place Cameras shell. The top-level URL stays on exopace.net; cams loads in an iframe. */
import http from "node:http";
import https from "node:https";

const CAMS_MAP = "https://cams.exopace.net/map";

function baseOf(page) {
  return page.__exoBase || new URL(page.url()).origin;
}

function getText(url) {
  return new Promise((resolve, reject) => {
    const lib = String(url).startsWith("https:") ? https : http;
    const req = lib.get(url, { timeout: 15000 }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(new Error("timeout " + url)); });
  });
}

async function frameSrc(page) {
  return page.$eval("#cams-frame", (el) => el.getAttribute("src"));
}

export const flows = {
  cameras: [
    {
      name: "plain /cameras/ stays on exopace.net and frames the cams map",
      test: async (page) => {
        await page.goto(baseOf(page) + "/cameras/", { waitUntil: "domcontentloaded", timeout: 15000 });
        await new Promise((r) => setTimeout(r, 600));
        const top = new URL(page.url());
        const src = await frameSrc(page);
        const ok = top.pathname === "/cameras/" && !top.hostname.includes("cams.exopace.net")
          && !!src && src.startsWith(CAMS_MAP) && src.includes("embed=1");
        return { ok, detail: "top=" + page.url() + " frame=" + src };
      }
    },
    {
      name: "hash cam+at maps to camera query inside the frame",
      test: async (page) => {
        await page.goto(baseOf(page) + "/cameras/#cam=opencctv:arcgis-TN-lamar&at=35.1495,-90.0490", { waitUntil: "domcontentloaded", timeout: 15000 });
        await new Promise((r) => setTimeout(r, 600));
        const top = new URL(page.url());
        const src = await frameSrc(page);
        const u = new URL(src, CAMS_MAP);
        const ok = top.pathname.startsWith("/cameras")
          && u.origin + u.pathname === CAMS_MAP
          && u.searchParams.get("embed") === "1"
          && u.searchParams.get("camera") === "opencctv:arcgis-TN-lamar"
          && u.searchParams.get("lat") === "35.1495"
          && u.searchParams.get("lon") === "-90.0490"
          && u.searchParams.get("z") === "13";
        return { ok, detail: "top=" + page.url() + " frame=" + src };
      }
    },
    {
      name: "hash without coordinates still opens the camera in the frame",
      test: async (page) => {
        await page.goto(baseOf(page) + "/cameras/#cam=only-an-id", { waitUntil: "domcontentloaded", timeout: 15000 });
        await new Promise((r) => setTimeout(r, 600));
        const top = new URL(page.url());
        const src = await frameSrc(page);
        const u = new URL(src, CAMS_MAP);
        const ok = top.pathname.startsWith("/cameras")
          && u.searchParams.get("camera") === "only-an-id"
          && !u.searchParams.has("lat")
          && !u.searchParams.has("lon");
        return { ok, detail: "top=" + page.url() + " frame=" + src };
      }
    },
    {
      name: "page source embeds cams and does not replace the top-level location",
      test: async (page) => {
        const body = await getText(baseOf(page) + "/cameras/");
        const hasFrame = body.includes('id="cams-frame"') && body.includes(CAMS_MAP + "?embed=1");
        const noBounce = !body.includes("location.replace");
        return { ok: hasFrame && noBounce, detail: "frame=" + hasFrame + " noBounce=" + noBounce };
      }
    }
  ]
};

flows.cameras.push(
  {
    name: "#view=account frames the cams account, top stays on exopace.net",
    test: async (page) => {
      await page.goto(baseOf(page) + "/cameras/#view=account", { waitUntil: "domcontentloaded", timeout: 15000 });
      await new Promise((r) => setTimeout(r, 800));
      const src = await frameSrc(page);
      const title = await page.$eval("#cams-frame", (el) => el.getAttribute("title"));
      const top = new URL(page.url());
      return { ok: top.hostname === new URL(baseOf(page)).hostname && src === "https://cams.exopace.net/account?embed=1" && title === "Cameras account", detail: "top=" + page.url() + " frame=" + src + " title=" + title };
    }
  },
  {
    name: "#view=alerts frames cams alerts, top stays on exopace.net",
    test: async (page) => {
      await page.goto(baseOf(page) + "/cameras/#view=alerts", { waitUntil: "domcontentloaded", timeout: 15000 });
      await new Promise((r) => setTimeout(r, 800));
      const src = await frameSrc(page);
      const top = new URL(page.url());
      return { ok: top.hostname === new URL(baseOf(page)).hostname && src === "https://cams.exopace.net/alerts?embed=1", detail: "top=" + page.url() + " frame=" + src };
    }
  },
  {
    name: "switching #view back to the map restores the map in the frame",
    test: async (page) => {
      await page.evaluate(() => { location.hash = ""; });
      await new Promise((r) => setTimeout(r, 800));
      const src = await frameSrc(page);
      return { ok: src === "https://cams.exopace.net/map?embed=1", detail: "top=" + page.url() + " frame=" + src };
    }
  }
);
