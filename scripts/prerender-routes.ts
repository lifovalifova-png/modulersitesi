/**
 * prerender-routes.ts — site haritasındaki statik, kategori ve şehir×kategori rotaları için
 * build-time HEAD üretimi (gövde SPA olarak kalır).
 *
 * Neden: Bu rotalar ham HTML'de dist/index.html'in genel başlık/açıklamasını gösteriyordu.
 * JS çalıştırmayan tarayıcılar (sosyal ağ önizlemeleri, bazı arama/AI botları) her sayfayı
 * ana sayfa sanıyordu. Burada her rota için dist/{rota}/index.html yazılır; head'de doğru
 * title/description/canonical/OG/Twitter bulunur. React yüklendiğinde SEOMeta aynı değerleri yazar.
 *
 * postbuild aşamasında prerender-blog.ts'den SONRA çalışır. Kök dist/index.html'e DOKUNMAZ:
 * o dosya firma/ilan gibi dinamik rotaların ortak şablonudur.
 *
 * UYARI: Başlık ve açıklamalar ilgili sayfaların <SEOMeta> değerlerinin kopyasıdır.
 * Bir sayfanın SEOMeta'sını değiştirirsen burayı da güncelle (prerender-blog.ts ile aynı desen).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { SEO_CITIES, SEO_CATEGORIES } from '../src/data/seo-pages';
import { CATEGORIES } from '../src/data/categories';
import tr from '../src/i18n/tr';

const BASE_URL      = 'https://www.modulerpazar.com';
const DEFAULT_IMAGE = `${BASE_URL}/og-image.png`;

interface RouteMeta { path: string; title: string; description: string }

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ── Statik sayfalar (değerler sayfa bileşenlerindeki SEOMeta'dan) ── */
const STATIC: RouteMeta[] = [
  { path: '/blog', title: 'Blog — Modüler Yapı Rehberi | ModülerPazar',
    description: 'Prefabrik ev, çelik yapı, konteyner ev ve tiny house hakkında uzman içerikler. Fiyatlar, ruhsatlar, karşılaştırmalar ve daha fazlası.' },
  { path: '/firmalar', title: `${tr['firms.pageTitle']} | ModülerPazar`, description: tr['firms.seoDesc'] },
  { path: '/talep-olustur', title: 'Ücretsiz Teklif Al — Modüler Yapı | ModülerPazar',
    description: 'Modüler yapı talebi oluşturun, doğrulanmış firmalardan ücretsiz teklif alın. Prefabrik, çelik yapı, konteyner ev ve daha fazlası.' },
  { path: '/sss', title: 'Sık Sorulan Sorular — ModülerPazar',
    description: 'Modüler yapı alım sürecine dair merak edilenlerin cevapları. Teklif alma, firma seçimi, ödeme ve garanti konularında SSS.' },
  { path: '/nasil-kullanilir', title: 'ModülerPazar Nasıl Kullanılır? Alıcı ve Satıcı Rehberi',
    description: "ModülerPazar'ı nasıl kullanacağınızı adım adım öğrenin. Alıcılar için teklif alma, satıcılar için ilan verme rehberi. Fiyatlandırma ve SSS." },
  { path: '/haberler', title: 'Modüler Yapı Sektör Haberleri — ModülerPazar',
    description: 'Prefabrik ev, konteyner, tiny house ve modüler yapı sektöründen güncel haberler. AA, Hürriyet, Reuters ve sektör kaynaklarından derlenen son haberler.' },
  { path: '/etkinlikler', title: 'Modüler Yapı Fuarları ve Etkinlikleri | ModülerPazar',
    description: "Türkiye'deki prefabrik, modüler yapı, konteyner ev, tiny house fuarları ve sektör etkinlikleri. Yaklaşan fuarları keşfedin." },
  { path: '/hakkimizda', title: 'Hakkımızda — ModülerPazar',
    description: 'ModülerPazar neden kuruldu, nasıl çalışır ve sizi neden tercih etmelisiniz? Hikayemizi, misyonumuzu ve değerlerimizi keşfedin.' },
  { path: '/fiyat-hesapla', title: 'Fiyat Hesaplayıcı — Prefabrik ve Modüler Yapı Maliyeti',
    description: 'Yapı tipi ve metrekareye göre prefabrik ev, çelik yapı, konteyner ev ve tiny house maliyetini hesaplayın. Ücretsiz tahmini fiyat aralığı.' },
  { path: '/satici-formu', title: 'Satıcı Kaydı — Firmanızı Listeleyin | ModülerPazar',
    description: "ModülerPazar'da firmanızı ücretsiz listeleyin. Binlerce alıcıya ulaşın, teklif alın. Prefabrik, çelik yapı, konteyner ve tiny house üreticileri için." },
  { path: '/kvkk', title: 'KVKK Aydınlatma Metni — ModülerPazar',
    description: 'ModülerPazar kişisel verilerin korunması kanunu (KVKK) kapsamında aydınlatma metni.' },
  { path: '/gizlilik', title: 'Gizlilik Politikası — ModülerPazar',
    description: 'ModülerPazar gizlilik politikası: verilerinizin nasıl toplandığı, kullanıldığı ve korunduğu hakkında bilgi.' },
  { path: '/kullanim-kosullari', title: 'Kullanım Koşulları — ModülerPazar',
    description: 'ModülerPazar platformunu kullanım koşulları ve kullanıcı sözleşmesi.' },
];

/* ── Kategori sayfaları (CategoryPage.tsx ile aynı formül, TR) ── */
const CATEGORY_ROUTES: RouteMeta[] = CATEGORIES.map((c) => {
  const pageTitle = tr[`catFull.${c.slug}`] ?? c.fullName;
  return {
    path: `/kategori/${c.slug}`,
    title: `${pageTitle} İlanları`,
    description: `${pageTitle} ilanları — ModülerPazar'da ${pageTitle.toLowerCase()} fiyatları ve firmaları. Ücretsiz teklif alın.`,
  };
});

/* ── Şehir × kategori sayfaları (SehirKategoriPage.tsx ile aynı formül) ── */
const CITY_ROUTES: RouteMeta[] = SEO_CATEGORIES.flatMap((cat) =>
  SEO_CITIES.map((city) => ({
    path: `/${cat.slug}/${city.slug}`,
    title: `${city.name} ${cat.name} - Onaylı Üreticiler ve Fiyatlar`,
    description: `${city.name}'da ${cat.name.toLowerCase()} üreten onaylı firmalar, güncel ${cat.m2Range.min}-${cat.m2Range.max} m² ürün listesi ve ${city.fiyatAraligi.min.toLocaleString('tr-TR')}-${city.fiyatAraligi.max.toLocaleString('tr-TR')} TL/m² fiyat aralığı.`,
  })),
);

const distDir  = resolve(process.cwd(), 'dist');
const template = readFileSync(resolve(distDir, 'index.html'), 'utf-8');

let yazilan = 0;
for (const r of [...STATIC, ...CATEGORY_ROUTES, ...CITY_ROUTES]) {
  // SEOMeta.tsx ile aynı: başlıkta marka yoksa sona ekle
  const fullTitle = r.title.includes('ModülerPazar') ? r.title : `${r.title} | ModülerPazar`;
  const canonical = `${BASE_URL}${r.path}`;
  const headTags = [
    `<title>${esc(fullTitle)}</title>`,
    `<meta name="description" content="${esc(r.description)}" />`,
    `<link rel="canonical" href="${esc(canonical)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${esc(fullTitle)}" />`,
    `<meta property="og:description" content="${esc(r.description)}" />`,
    `<meta property="og:image" content="${esc(DEFAULT_IMAGE)}" />`,
    `<meta property="og:url" content="${esc(canonical)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(fullTitle)}" />`,
    `<meta name="twitter:description" content="${esc(r.description)}" />`,
    `<meta name="twitter:image" content="${esc(DEFAULT_IMAGE)}" />`,
  ].join('\n  ');

  // prerender-blog.ts ile aynı: genel title ve helmet-yönetimli (data-rh) tag'leri çıkar, yenilerini göm
  const html = template
    .replace(/<title>[\s\S]*?<\/title>/, '')
    .replace(/\s*<(?:meta|link)\b[^>]*\bdata-rh="true"[^>]*>/g, '')
    .replace('</head>', `  ${headTags}\n</head>`);

  const outDir = resolve(distDir, ...r.path.split('/').filter(Boolean));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, 'index.html'), html, 'utf-8');
  yazilan++;
}

console.log(`[prerender-routes] ${yazilan} dosya yazıldı → dist/{rota}/index.html`);
