// Build-time static HTML for every public page.
//
// The storefront is a single-page app: without this, a crawler that does not
// run JavaScript (Bing's first pass, AI search tools, link previews) sees an
// empty <div id="root">. For each public route this writes dist/<route>.html
// (served by Vercel's cleanUrls; other routes are rewritten to /app, the
// shell, which with cleanUrls must be named without ".html") with:
//   - the page's own <title>, description, canonical, Open Graph and JSON-LD
//     (marked data-default: the app replaces them on start-up), and
//   - the page's text content (H1, intro, prices, specs, links) inside #root.
// React's createRoot clears #root when it starts, so shoppers see exactly the
// same app as before; the static copy is for crawlers and is the same content
// the page shows. It carries `hidden` so it never flashes on screen while the
// app loads. People without JavaScript get the <noscript> fallback instead.
//
// Title patterns here must match src/lib/seo.ts (productTitle, categoryTitle).

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ksh = (n) => `KSh ${new Intl.NumberFormat('en-KE', { maximumFractionDigits: 0 }).format(Number(n))}`;
const clip = (s, max = 158) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
};
const jsonLd = (data) => JSON.stringify(data).replace(/</g, '\\u003c');

/** "[Name] – KSh [price] | Mandela Heritage Furniture Nairobi" (from-price when variants differ). */
export function productTitle(name, min, max) {
  const price = min > 0 ? `${max > min ? 'from ' : ''}${ksh(min)}` : '';
  return `${name}${price ? ` – ${price}` : ''} | Mandela Heritage Furniture Nairobi`;
}

/** "[Category] in Nairobi, Kenya – Prices & Delivery | Mandela Heritage Furniture" */
export function categoryTitle(name) {
  return `${name} in Nairobi, Kenya – Prices & Delivery | Mandela Heritage Furniture`;
}

function headTags({ title, description, url, image, type = 'website', ld = [] }) {
  const tags = [
    `<title data-default>${esc(title)}</title>`,
    `<meta data-default name="description" content="${esc(description)}" />`,
    `<meta data-default name="robots" content="index, follow, max-image-preview:large, max-snippet:-1" />`,
    `<link data-default rel="canonical" href="${esc(url)}" />`,
    `<meta data-default property="og:site_name" content="Mandela Heritage Furniture" />`,
    `<meta data-default property="og:locale" content="en_KE" />`,
    `<meta data-default property="og:type" content="${type}" />`,
    `<meta data-default property="og:title" content="${esc(title)}" />`,
    `<meta data-default property="og:description" content="${esc(description)}" />`,
    `<meta data-default property="og:url" content="${esc(url)}" />`,
    `<meta data-default property="og:image" content="${esc(image)}" />`,
    `<meta data-default name="twitter:card" content="summary_large_image" />`,
    `<meta data-default name="twitter:title" content="${esc(title)}" />`,
    `<meta data-default name="twitter:description" content="${esc(description)}" />`,
    `<meta data-default name="twitter:image" content="${esc(image)}" />`,
  ];
  if (ld.length) tags.push(`<script data-default type="application/ld+json">${jsonLd(ld.length === 1 ? ld[0] : ld)}</script>`);
  return tags.join('\n    ');
}

/** Replaces the template's default head tags, fills #root and the noscript fallback. */
function page(template, head, body, noscript) {
  return template
    .replace(/<title data-default>[\s\S]*?<\/title>\s*/g, '')
    .replace(/<meta\s+data-default[^>]*>\s*/g, '')
    .replace('</head>', `    ${head}\n  </head>`)
    .replace('<div id="root"></div>', `<div id="root"><div data-prerendered hidden>\n${body}\n</div></div>`)
    .replace(/<noscript>[\s\S]*?<\/noscript>/, `<noscript>\n${noscript}\n    </noscript>`);
}

const link = (href, text) => `<a href="${esc(href)}">${esc(text)}</a>`;
const crumbsHtml = (crumbs) =>
  `<nav aria-label="Breadcrumb"><ol>${crumbs.map((c, i) => `<li>${i < crumbs.length - 1 ? link(c.path, c.name) : esc(c.name)}</li>`).join('')}</ol></nav>`;
const breadcrumbLd = (site, crumbs) => ({
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: `${site}${c.path}` })),
});

/**
 * Generates the static pages. `data` comes from generate-seo-files.mjs (public
 * Supabase rows only). Returns the number of pages written.
 */
export function prerender({ dist, site, template, data, pageKeywords, categoryKeywords }) {
  const { settings, categories, products, variants, options, images, zones, projects } = data;
  const store = settings.store_name || 'Mandela Heritage Furniture';
  const contact = settings.contact ?? {};
  const hours = Array.isArray(settings.opening_hours) ? settings.opening_hours : [];
  const social = settings.social ?? {};
  const wa = settings.whatsapp_number ? `https://wa.me/${settings.whatsapp_number}` : null;
  const logo = `${site}/icon-512.png`;
  const abs = (u) => (!u ? logo : /^https?:\/\//.test(u) ? u : `${site}${u.startsWith('/') ? '' : '/'}${u}`);

  const topCats = categories.filter((c) => !c.parent_id);
  const childrenOf = (id) => categories.filter((c) => c.parent_id === id);
  const catById = new Map(categories.map((c) => [c.id, c]));
  const imagesOf = (id) => images.filter((i) => i.product_id === id);
  const variantsOf = (id) => variants.filter((v) => v.product_id === id);
  const optionsOf = (id) => options.filter((o) => o.product_id === id);

  /** Live price range and stock, the same rules as the storefront. */
  const priced = products.map((p) => {
    const vs = p.has_variants ? variantsOf(p.id) : [];
    const prices = vs.length ? vs.map((v) => Number(v.price ?? p.price)) : [Number(p.price)];
    const stock = vs.length ? vs.reduce((s, v) => s + Number(v.stock_quantity ?? 0), 0) : Number(p.stock_quantity ?? 0);
    return { ...p, min: Math.min(...prices), max: Math.max(...prices), stock, variants: vs };
  });

  const productItem = (p) => `<li>${link(`/product/${p.slug}`, p.name)}: ${p.max > p.min ? 'from ' : ''}${esc(ksh(p.min))}</li>`;

  // Shared site-wide block: categories, contact details and opening hours (the footer's content).
  const footer = `<footer>
<h2>Shop by category</h2>
<ul>${topCats.map((c) => `<li>${link(`/category/${c.slug}`, c.name)}</li>`).join('')}</ul>
<h2>Visit or contact ${esc(store)}</h2>
<p>${esc(store)}${contact.address ? `, ${esc(contact.address)}` : ''}, Kenya.${contact.phone ? ` Phone: <a href="tel:${esc(contact.phone.replace(/\s/g, ''))}">${esc(contact.phone)}</a>.` : ''}${wa ? ` WhatsApp: ${link(wa, contact.phone || 'chat with us')}.` : ''}</p>
${hours.length ? `<ul>${hours.map((h) => `<li>${esc(h.days)}: ${esc(h.hours)}</li>`).join('')}</ul>` : ''}
<p>${link('/delivery', 'Delivery')} · ${link('/payment', 'Payment options')} · ${link('/faq', 'FAQ')} · ${link('/custom-request', 'Custom orders')} · ${link('/track-order', 'Track an order')} · ${link('/contact', 'Contact')}</p>
</footer>`;

  // Visible fallback for visitors without JavaScript. The heading is an H1 only
  // on the home page; other pages already have their own H1.
  const noscript = (isHome) => `      <div style="max-width:720px;margin:40px auto;padding:0 16px;font-family:system-ui,sans-serif;line-height:1.6;color:#0f1d3a">
        ${isHome ? '<h1>' : '<p style="font-size:1.4em;font-weight:700">'}Furniture Shop in Nairobi – Sofas, Beds, Dining Sets &amp; Custom Furniture${isHome ? '</h1>' : '</p>'}
        <p>${esc(store)} makes and sells furniture for Kenyan homes and offices, with prices online and delivery across Kenya. This site needs JavaScript to shop online; you can also order on WhatsApp.</p>
        <p>${topCats.map((c) => link(`${site}/category/${c.slug}`, c.name)).join(' · ')}</p>
        <p><strong>${esc(store)}</strong>${contact.address ? `, ${esc(contact.address)}, Kenya` : ''}${contact.phone ? ` · ${esc(contact.phone)}` : ''}${wa ? ` · ${link(wa, 'WhatsApp')}` : ''}</p>
      </div>`;

  const storeLd = {
    '@context': 'https://schema.org',
    '@type': 'FurnitureStore',
    '@id': `${site}/#store`,
    name: store,
    url: `${site}/`,
    logo: { '@type': 'ImageObject', url: logo, width: 512, height: 512 },
    image: logo,
    telephone: contact.phone || undefined,
    email: contact.email || undefined,
    address: { '@type': 'PostalAddress', streetAddress: contact.address || undefined, addressLocality: 'Nairobi', addressCountry: 'KE' },
    geo: contact.map_coords
      ? { '@type': 'GeoCoordinates', latitude: Number(contact.map_coords.split(',')[0]), longitude: Number(contact.map_coords.split(',')[1]) }
      : undefined,
    hasMap: contact.map_url || undefined,
    openingHours: hours.length ? hours.map((h) => `${h.days} ${h.hours}`) : undefined,
    currenciesAccepted: 'KES',
    paymentAccepted: 'M-Pesa, Bank transfer',
    priceRange: 'KSh',
    areaServed: { '@type': 'Country', name: 'Kenya' },
    sameAs: [social.facebook, social.instagram, social.tiktok, settings.google_reviews?.url].filter(Boolean),
  };

  let count = 0;
  const write = (route, head, body) => {
    const file = route === '/' ? resolve(dist, 'index.html') : resolve(dist, `${route.slice(1)}.html`);
    mkdirSync(dirname(file), { recursive: true });
    // Each static page already has its H1 in the body, so the fallback heading
    // is never a second H1.
    writeFileSync(file, page(template, head, body, noscript(false)));
    count++;
  };

  // Home
  const featured = priced.filter((p) => p.is_featured).slice(0, 8);
  const newest = [...priced].sort((a, b) => (b.created_at > a.created_at ? 1 : -1)).slice(0, 8);
  write(
    '/',
    headTags({
      title: pageKeywords.home.title,
      description: pageKeywords.home.description,
      url: `${site}/`,
      image: logo,
      ld: [
        storeLd,
        {
          '@context': 'https://schema.org',
          '@type': 'WebSite',
          '@id': `${site}/#website`,
          name: store,
          alternateName: 'Mandela Heritage Furnitures',
          url: `${site}/`,
          inLanguage: 'en-KE',
          publisher: { '@id': `${site}/#store` },
          potentialAction: {
            '@type': 'SearchAction',
            target: { '@type': 'EntryPoint', urlTemplate: `${site}/shop?q={search_term_string}` },
            'query-input': 'required name=search_term_string',
          },
        },
      ],
    }),
    `<main>
<h1>Furniture Shop in Nairobi – Sofas, Beds, Dining Sets &amp; Custom Furniture</h1>
<p>${esc(store)} makes and sells furniture for Kenyan homes and offices: sofa sets and L-shaped sofas, beds and wardrobes, dining tables and chairs, mattresses and office furniture. Every piece has its price shown online, so you can compare before you order, then confirm on WhatsApp and pay by M-Pesa or bank transfer.</p>
<p>Need something that fits your space exactly? We also take ${link('/custom-request', 'custom made furniture')} orders in your size, fabric and finish. We deliver across Kenya${zones.length ? ` (${esc(zones.map((z) => z.name).join(', '))})` : ''}; see ${link('/delivery', 'delivery fees and times')}.</p>
<h2>Shop by category</h2>
<ul>${topCats.map((c) => `<li>${link(`/category/${c.slug}`, c.name)}${c.description ? `: ${esc(c.description)}` : ''}</li>`).join('')}</ul>
${featured.length ? `<h2>Featured</h2><ul>${featured.map(productItem).join('')}</ul>` : ''}
<h2>New arrivals</h2>
<ul>${newest.map(productItem).join('')}</ul>
<h2>How ordering works</h2>
<ol><li>Choose your pieces and place the order online.</li><li>We confirm the order, delivery date and total on WhatsApp.</li><li>Pay by M-Pesa or bank transfer, then we deliver.</li></ol>
</main>
${footer}`,
  );

  // Main pages with fixed text.
  const mainPages = [
    ['/shop', pageKeywords.shop, 'All furniture'],
    ['/categories', pageKeywords.collections, 'Furniture categories'],
    ['/custom-request', pageKeywords.custom, 'Request a custom piece'],
    ['/contact', pageKeywords.contact, 'Visit or contact us'],
    ['/delivery', pageKeywords.delivery, 'Delivery and installation'],
    ['/payment', pageKeywords.payment, 'Payment options'],
    ['/faq', { title: 'Furniture FAQ: Delivery, Payment & Orders', description: 'Answers about ordering furniture from Mandela Heritage Furniture: delivery across Kenya, payment by M-Pesa or bank transfer, custom orders and returns.' }, 'Frequently asked questions'],
    ['/track-order', { title: 'Track Your Furniture Order', description: 'Track your Mandela Heritage Furniture order with your order number and phone number, and see its status and expected delivery date.' }, 'Track your order'],
    ['/projects', pageKeywords.projects, 'Spaces we have furnished'],
  ];
  for (const [route, kw, h1] of mainPages) {
    let extra = '';
    if (route === '/shop') extra = `<ul>${priced.map(productItem).join('')}</ul>`;
    if (route === '/categories')
      extra = topCats
        .map((c) => `<h2>${link(`/category/${c.slug}`, c.name)}</h2><ul>${childrenOf(c.id).map((s) => `<li>${link(`/category/${s.slug}`, s.name)}</li>`).join('')}</ul>`)
        .join('');
    if (route === '/delivery' || route === '/contact')
      extra = `<h2>Delivery areas and fees</h2><ul>${zones.map((z) => `<li>${esc(z.name)}: ${Number(z.fee) > 0 ? esc(ksh(z.fee)) : 'free'}, ${z.estimated_days_min === z.estimated_days_max ? `${z.estimated_days_min} day${z.estimated_days_min === 1 ? '' : 's'}` : `${z.estimated_days_min}–${z.estimated_days_max} days`}</li>`).join('')}</ul>`;
    if (route === '/projects') extra = `<ul>${projects.map((p) => `<li>${link(`/projects/${p.slug}`, p.title)}${p.summary ? `: ${esc(p.summary)}` : ''}</li>`).join('')}</ul>`;
    const title = kw.title.includes('|') ? kw.title : `${kw.title} | ${store}`;
    const crumbs = [{ name: 'Home', path: '/' }, { name: h1, path: route }];
    write(
      route,
      headTags({ title, description: kw.description, url: `${site}${route}`, image: logo, ld: [breadcrumbLd(site, crumbs)] }),
      `<main>${crumbsHtml(crumbs)}<h1>${esc(h1)}</h1><p>${esc(kw.description)}</p>${extra}</main>\n${footer}`,
    );
  }

  // Categories (every active one, so links never land on an empty shell).
  for (const c of categories) {
    const parent = c.parent_id ? catById.get(c.parent_id) : null;
    const subtree = new Set([c.id, ...childrenOf(c.id).map((s) => s.id)]);
    const items = priced.filter((p) => subtree.has(p.category_id));
    const kw = categoryKeywords[c.slug];
    const min = items.length ? Math.min(...items.map((p) => p.min)) : 0;
    const lead = kw?.lead ?? `${c.name} in Kenya with prices online`;
    const description = clip(
      `${lead}${min ? `, from ${ksh(min)}` : ''}. Made in our Nairobi workshop, delivered across Kenya with next-day delivery in Nairobi for in-stock pieces.`,
    );
    // Same trail as the category page.
    const crumbs = [
      { name: 'Home', path: '/' },
      { name: 'Collections', path: '/categories' },
      ...(parent ? [{ name: parent.name, path: `/category/${parent.slug}` }] : []),
      { name: c.name, path: `/category/${c.slug}` },
    ];
    write(
      `/category/${c.slug}`,
      headTags({
        title: categoryTitle(c.name),
        description,
        url: `${site}/category/${c.slug}`,
        image: abs(c.image_url),
        ld: [
          breadcrumbLd(site, crumbs),
          {
            '@context': 'https://schema.org',
            '@type': 'CollectionPage',
            name: c.name,
            url: `${site}/category/${c.slug}`,
            mainEntity: {
              '@type': 'ItemList',
              numberOfItems: items.length,
              itemListElement: items.slice(0, 50).map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: `${site}/product/${p.slug}`, name: p.name })),
            },
          },
        ],
      }),
      `<main>${crumbsHtml(crumbs)}<h1>${esc(c.name)}</h1>
<p>${esc(c.description ?? '')}</p><p>${esc(lead)}.</p>
${childrenOf(c.id).length ? `<h2>Browse ${esc(c.name.toLowerCase())}</h2><ul>${childrenOf(c.id).map((s) => `<li>${link(`/category/${s.slug}`, s.name)}</li>`).join('')}</ul>` : ''}
<h2>${items.length} piece${items.length === 1 ? '' : 's'}</h2>
${items.length ? `<ul>${items.map(productItem).join('')}</ul>` : '<p>No pieces in this category yet. Ask us on WhatsApp: we may be able to make it.</p>'}
</main>
${footer}`,
    );
  }

  // Products
  for (const p of priced) {
    const cat = catById.get(p.category_id);
    const imgs = imagesOf(p.id);
    const opts = optionsOf(p.id);
    const altFor = (img, i) => img.alt_text || `${p.colour ? `${p.colour} ` : ''}${p.name}${i ? ` (photo ${i + 1})` : ''} – ${store} Nairobi`;
    const priceText = `${p.max > p.min ? 'From ' : ''}${ksh(p.min)}`;
    const stockText = p.is_made_to_order ? `Made to order${p.lead_time_days ? `, ready in about ${p.lead_time_days} days` : ''}` : p.stock > 0 ? 'In stock' : 'Out of stock';
    const description = clip(
      `${p.name} price in Kenya: ${priceText.toLowerCase().startsWith('from') ? priceText.replace('From', 'from') : priceText}. ${p.description ?? ''} Delivered across Kenya, next day in Nairobi for in-stock pieces.`,
    );
    // Same trail as the product page.
    const crumbs = [
      { name: 'Home', path: '/' },
      { name: 'Shop', path: '/shop' },
      ...(cat ? [{ name: cat.name, path: `/category/${cat.slug}` }] : []),
      { name: p.name, path: `/product/${p.slug}` },
    ];
    const url = `${site}/product/${p.slug}`;
    const imageUrls = imgs.map((i) => abs(i.url));
    const availability = (stock) => (p.is_made_to_order ? 'https://schema.org/PreOrder' : stock > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock');
    const offer = (price, stock) => ({
      '@type': 'Offer',
      url,
      priceCurrency: 'KES',
      price: Number(price),
      itemCondition: 'https://schema.org/NewCondition',
      availability: availability(stock),
      seller: { '@type': 'Organization', name: store },
      shippingDetails: { '@type': 'OfferShippingDetails', shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'KE' } },
    });
    const common = { description: p.description ?? undefined, brand: { '@type': 'Brand', name: store }, category: cat?.name, material: p.materials ?? undefined, color: p.colour ?? undefined };
    const productLd = p.variants.length
      ? {
          '@context': 'https://schema.org',
          '@type': 'ProductGroup',
          '@id': `${url}#product`,
          name: p.name,
          url,
          image: imageUrls,
          productGroupID: p.sku ?? p.slug,
          ...common,
          hasVariant: p.variants.map((v) => {
            const label = Object.values(v.option_values ?? {}).join(' / ');
            return { '@type': 'Product', name: label ? `${p.name} (${label})` : p.name, sku: v.sku ?? undefined, image: imageUrls[0], offers: offer(v.price ?? p.price, v.stock_quantity) };
          }),
        }
      : { '@context': 'https://schema.org', '@type': 'Product', '@id': `${url}#product`, name: p.name, url, image: imageUrls, sku: p.sku ?? undefined, ...common, offers: offer(p.price, p.stock) };
    const related = priced.filter((r) => r.id !== p.id && r.category_id === p.category_id).slice(0, 4);
    write(
      `/product/${p.slug}`,
      headTags({ title: productTitle(p.name, p.min, p.max), description, url, image: imageUrls[0] ?? logo, type: 'product', ld: [productLd, breadcrumbLd(site, crumbs)] }),
      `<main>${crumbsHtml(crumbs)}
<h1>${esc(p.name)}</h1>
<p><strong>${esc(priceText)}</strong>${p.compare_at_price && Number(p.compare_at_price) > p.min ? ` (was ${esc(ksh(p.compare_at_price))})` : ''}. ${esc(stockText)}.</p>
${imgs.map((img, i) => `<img src="${esc(abs(img.url))}" alt="${esc(altFor(img, i))}" loading="lazy" />`).join('\n')}
${p.description ? `<p>${esc(p.description)}</p>` : ''}
<h2>Product details</h2>
<ul>${p.dimensions ? `<li>Dimensions: ${esc(p.dimensions)}</li>` : ''}${p.materials ? `<li>Materials: ${esc(p.materials)}</li>` : ''}${p.colour ? `<li>Colour: ${esc(p.colour)}</li>` : ''}${p.sku ? `<li>SKU: ${esc(p.sku)}</li>` : ''}</ul>
${opts.length ? `<h2>Options</h2><ul>${opts.map((o) => `<li>${esc(o.name)}: ${esc((o.values ?? []).join(', '))}</li>`).join('')}</ul>` : ''}
${p.variants.length ? `<h3>Prices by option</h3><ul>${p.variants.map((v) => `<li>${esc(Object.values(v.option_values ?? {}).join(' / '))}: ${esc(ksh(v.price ?? p.price))}</li>`).join('')}</ul>` : ''}
<h2>Delivery</h2>
<ul>${zones.map((z) => `<li>${esc(z.name)}: ${p.free_delivery || Number(z.fee) === 0 ? 'free delivery' : esc(ksh(z.fee))}, ${z.estimated_days_min}–${z.estimated_days_max} days</li>`).join('')}</ul>
${related.length ? `<h2>Related products</h2><ul>${related.map(productItem).join('')}</ul>` : ''}
</main>
${footer}`,
    );
  }

  // Furnishing projects
  for (const pr of projects) {
    const crumbs = [{ name: 'Home', path: '/' }, { name: 'Projects', path: '/projects' }, { name: pr.title, path: `/projects/${pr.slug}` }];
    const photos = [pr.cover_image_url, ...(pr.gallery ?? [])].filter(Boolean);
    write(
      `/projects/${pr.slug}`,
      headTags({
        title: `${pr.title}: Furnishing Project | Mandela Heritage`,
        description: clip(pr.summary ?? `${pr.title}: a space furnished by ${store}.`),
        url: `${site}/projects/${pr.slug}`,
        image: abs(photos[0]),
        ld: [breadcrumbLd(site, crumbs)],
      }),
      `<main>${crumbsHtml(crumbs)}<h1>${esc(pr.title)}</h1>${pr.summary ? `<p>${esc(pr.summary)}</p>` : ''}
${photos.slice(0, 10).map((u, i) => `<img src="${esc(abs(u))}" alt="${esc(`${pr.title} – photo ${i + 1}`)}" loading="lazy" />`).join('\n')}
</main>
${footer}`,
    );
  }

  return count;
}
