import yaml from "js-yaml";

// Префикс для GitHub Pages (например, /union-media-site). Локально пустой.
const PATH_PREFIX = (process.env.PATH_PREFIX || "").replace(/\/$/, "");

export default function (eleventyConfig) {
  eleventyConfig.addDataExtension("yml,yaml", (contents) => yaml.load(contents));

  // Переписываем абсолютные внутренние ссылки в HTML: href="/x" -> href="/prefix/x"
  if (PATH_PREFIX) {
    eleventyConfig.addTransform("path-prefix", function (content) {
      if (!this.page.outputPath || !this.page.outputPath.endsWith(".html")) return content;
      return content.replace(
        /(\s(?:href|src|action|poster)=["'])\/(?!\/)/g,
        `$1${PATH_PREFIX}/`
      );
    });
  }

  eleventyConfig.addPassthroughCopy("css");
  eleventyConfig.addPassthroughCopy("js");
  eleventyConfig.addPassthroughCopy("images");
  eleventyConfig.addPassthroughCopy("admin");
  eleventyConfig.addPassthroughCopy("_headers");

  eleventyConfig.addCollection("services", (api) =>
    api
      .getFilteredByGlob("src/content/services/*.md")
      .sort((a, b) => (a.data.order ?? 999) - (b.data.order ?? 999))
  );

  eleventyConfig.addCollection("works", (api) =>
    api
      .getFilteredByGlob("src/content/works/*.md")
      .sort((a, b) => (a.data.order ?? 999) - (b.data.order ?? 999))
  );

  eleventyConfig.addCollection("prices", (api) =>
    api
      .getFilteredByGlob("src/content/prices/*.md")
      .sort((a, b) => (a.data.order ?? 999) - (b.data.order ?? 999))
  );

  eleventyConfig.addCollection("letters", (api) =>
    api
      .getFilteredByGlob("src/content/letters/*.md")
      .sort((a, b) => (a.data.order ?? 999) - (b.data.order ?? 999))
  );

  eleventyConfig.addCollection("faq", (api) =>
    api
      .getFilteredByGlob("src/content/faq/*.md")
      .sort((a, b) => (a.data.order ?? 999) - (b.data.order ?? 999))
  );

  eleventyConfig.addFilter("byGroup", (items, group) =>
    (items || []).filter((item) => item.data.group === group)
  );

  eleventyConfig.addFilter("byType", (items, type) =>
    (items || []).filter((item) => item.data.type === type)
  );

  eleventyConfig.addFilter("byPlace", (items, place) =>
    (items || []).filter((item) => item.data.place === place)
  );

  eleventyConfig.addFilter("featured", (items) =>
    (items || []).filter((item) => Boolean(item.data.featured))
  );

  eleventyConfig.addFilter("withImage", (items) =>
    (items || []).filter((item) => Boolean(item.data.image))
  );

  eleventyConfig.addFilter("workSegments", (items) => {
    const set = new Set();
    for (const item of items || []) {
      for (const seg of item.data.segments || []) set.add(seg);
    }
    const order = ["horeca", "retail", "beauty", "office", "mall", "med", "fun", "other"];
    return order.filter((s) => set.has(s));
  });

  eleventyConfig.addFilter("segmentIn", (key, list) =>
    Array.isArray(list) && list.includes(key)
  );

  eleventyConfig.addFilter("bySlugList", (items, slugs) => {
    if (!Array.isArray(slugs) || !slugs.length) return [];
    const map = new Map((items || []).map((i) => [i.data.slug || i.fileSlug, i]));
    return slugs.map((s) => map.get(s)).filter(Boolean);
  });

  // JSON-LD для <script type="application/ld+json">: «<» экранируем, чтобы текст не закрыл тег.
  const jsonLd = (data) => JSON.stringify(data).replace(/</g, "\\u003c");
  const plainText = (html) =>
    String(html || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();

  eleventyConfig.addFilter("faqSchema", (items) =>
    jsonLd({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: (items || []).map((q) => ({
        "@type": "Question",
        name: q.data.question,
        acceptedAnswer: { "@type": "Answer", text: plainText(q.data.answer) },
      })),
    })
  );

  // trail: [{ name, url }] без «Главной»; у последнего пункта url не нужен, берём адрес страницы.
  eleventyConfig.addFilter("crumbSchema", (trail, siteUrl, pageUrl) => {
    const list = [{ name: "Главная", url: "/" }, ...(trail || [])];
    return jsonLd({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: list.map((c, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name: c.name,
        item: siteUrl + (i === list.length - 1 ? pageUrl : c.url),
      })),
    });
  });

  eleventyConfig.addFilter("joinSpaces", (arr) =>
    Array.isArray(arr) ? arr.join(" ") : arr || ""
  );

  return {
    dir: {
      input: "src",
      output: "_site",
      includes: "_includes",
      layouts: "_layouts",
      data: "_data",
    },
    templateFormats: ["njk", "md", "html"],
    htmlTemplateEngine: "njk",
    markdownTemplateEngine: "njk",
  };
}
