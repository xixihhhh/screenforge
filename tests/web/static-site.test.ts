import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const demo = "redaction-playground.html";
const homepage = "https://xixihhhh.github.io/screenforge/";
const read = (path: string) => readFileSync(path, "utf8");

it("ships the bilingual overview and matching structured data without client rendering", () => {
  for (const entry of ["web/index.html", "docs/index.html"]) {
    const html = read(entry);
    const body = html.split("<body>")[1]!.split("</body>")[0]!.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
    const text = body.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    expect(text.length).toBeGreaterThanOrEqual(800);
    expect(body).toContain("<h1>ScreenForge</h1>");
    expect(body).toContain('lang="zh-CN"');
    expect(body).toContain(`href="./${demo}"`);
    const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map(match => JSON.parse(match[1]!));
    const app = ld.find(data => data["@type"] === "SoftwareApplication");
    expect(app).toMatchObject({ "@context": "https://schema.org", name: "ScreenForge", url: homepage });
    expect(app.description).toMatch(/[\u4e00-\u9fff]/);
    const faq = ld.find(data => data["@type"] === "FAQPage");
    expect(faq.mainEntity.length).toBeGreaterThanOrEqual(4);
    for (const question of faq.mainEntity) {
      expect(text).toContain(question.name);
      expect(text).toContain(question.acceptedAnswer.text);
    }
  }
});

it("enforces strict self-referential canonical URLs across all published docs HTML pages", () => {
  const expectedCanonicals: Record<string, string> = {
    "docs/index.html": homepage,
    ["docs/" + demo]: homepage + demo,
  };
  for (const [file, expectedUrl] of Object.entries(expectedCanonicals)) {
    const html = read(file);
    const match = html.match(/<link\s+rel=["']canonical["']\s+href=["']([^"']+)["']/i);
    expect(match?.[1], file).toBe(expectedUrl);
  }
  const notFound = read("docs/404.html");
  expect(notFound).toContain('name="robots" content="noindex"');
  expect(notFound).not.toMatch(/rel=["']canonical["']/i);
});

it("links the standalone demo from both guides and precaches it separately", () => {
  for (const file of ["README.md", "README.zh-CN.md", "docs/sitemap.xml", "docs/llms.txt"]) {
    expect(read(file)).toContain(homepage + demo);
  }
  expect(read("docs/sw.js")).toContain("./" + demo);
  const html = read("docs/" + demo);
  expect(html.split("</head>")[0]).toContain('<script type="module" blocking="render">');
  expect(html).toContain('type="range"');
  expect(html).toContain("serviceWorker");
  expect(html).not.toMatch(/<script[^>]+src=|<link rel="stylesheet"|["']\.\/src\//);
});
