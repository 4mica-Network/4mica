import { links } from "@4mica/url";
import Footer from "@components/Footer";
import Header from "@components/Header";
import JsonLd from "@components/JsonLd";
import { metaFor } from "@seo/pages";
import { pageSchema } from "@seo/structuredData";
import { messages } from "@/i18n";

export const metadata = metaFor("/demo");

const content = messages.demo;

const VIDEO_SRC = "/assets/demo/4mica-demo.mp4";
const POSTER_SRC = "/assets/demo/4mica-demo-poster.jpg";

export default function DemoPage() {
  return (
    <div className="min-h-screen">
      <JsonLd data={pageSchema([{ name: "Demo", path: links.demo }])} />
      <Header />
      <div className="pt-32 pb-20">
        <section className="w-full">
          <div className="mx-auto max-w-3xl text-center">
            <p className="section-kicker">{content.kicker}</p>
            <h1 className="section-title text-balance font-normal">
              {content.title}
            </h1>
            <p className="section-lead mx-auto max-w-2xl">{content.lead}</p>
          </div>

          <div className="mx-auto mt-10 max-w-5xl overflow-hidden rounded-md border border-overlay/10 bg-surface">
            <video
              className="block aspect-video w-full"
              src={VIDEO_SRC}
              poster={POSTER_SRC}
              autoPlay
              muted
              loop
              playsInline
              controls
              preload="metadata"
              aria-label={content.videoLabel}
            />
          </div>

          <p className="mx-auto mt-4 max-w-5xl text-center text-ink-muted text-sm">
            {content.credit}{" "}
            <a
              href={links.partner.alignedLayer}
              target="_blank"
              rel="noreferrer"
              className="text-ink-strong underline underline-offset-2 transition-colors hover:text-ink-body"
            >
              {content.creditLink}
            </a>
          </p>

          <ol className="mx-auto mt-14 grid max-w-5xl divide-y divide-overlay/10 overflow-hidden rounded-md border border-overlay/10 lg:grid-cols-3 lg:divide-x lg:divide-y-0">
            {content.steps.map((step, index) => (
              <li key={step.title} className="bg-surface p-8">
                <span className="flex h-10 w-10 items-center justify-center rounded-md border border-overlay/10 bg-overlay/5 font-semibold text-ink-strong text-md">
                  {index + 1}
                </span>
                <h2 className="mt-5 font-semibold text-ink-strong text-xl">
                  {step.title}
                </h2>
                <p className="mt-3 text-ink-muted text-md leading-relaxed">
                  {step.desc}
                </p>
              </li>
            ))}
          </ol>

          <div className="mt-28 text-center">
            <h2 className="mx-auto max-w-2xl font-normal text-3xl text-ink-strong tracking-tight md:text-4xl">
              {content.ctaTitle}
            </h2>
            <p className="section-lead mx-auto max-w-xl">{content.ctaLead}</p>
            <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
              <a
                href={links.docs}
                className="btn btn-primary btn-lg btn-no-lift whitespace-nowrap font-semibold"
              >
                {messages.common.actions.startBuilding}
                <i className="ri-arrow-right-line text-md" />
              </a>
              <a
                href={links.mailto.sales}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-overlay/15 bg-overlay/5 px-5 py-2.5 font-semibold text-ink-strong text-md transition-colors hover:bg-overlay/10"
              >
                {messages.common.actions.talkToSales}
              </a>
            </div>
          </div>
        </section>
      </div>
      <Footer />
    </div>
  );
}
