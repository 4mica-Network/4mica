import { links } from "@4mica/url";
import { messages } from "@/i18n";
import type { PageSeo } from "./shared";

export const DEMO_SEO: PageSeo = {
  path: links.demo,
  title: messages.demo.seo.title,
  description: messages.demo.seo.description,
  keywords: [...messages.demo.seo.keywords],
  imageAlt: messages.demo.seo.imageAlt,
};
