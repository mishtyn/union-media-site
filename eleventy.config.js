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

  eleventyConfig.addFilter("bySlugList", (items, slugs) => {
    if (!Array.isArray(slugs) || !slugs.length) return [];
    const map = new Map((items || []).map((i) => [i.data.slug || i.fileSlug, i]));
    return slugs.map((s) => map.get(s)).filter(Boolean);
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
