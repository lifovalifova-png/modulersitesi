import { useState, useEffect, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  collection, query, where, onSnapshot,
  updateDoc, doc, getDoc, addDoc, arrayUnion, Timestamp, increment, serverTimestamp,
} from 'firebase/firestore';
import { toast } from 'sonner';
import {
  Building2, Bell, CheckCircle, XCircle, Phone, Mail,
  MapPin, Tag, Banknote, FileText, ChevronDown, ChevronUp, User,
  Package, AlertTriangle, Send, X, Clock, BookOpen, Image, Map, Circle,
} from 'lucide-react';
import { type Ilan, formatFiyat } from '../hooks/useIlanlar';
import { db } from '../lib/firebase';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { CATEGORIES } from '../data/categories';
import Header from '../components/Header';
import Footer from '../components/Footer';
import SEOMeta from '../components/SEOMeta';
import { sendTeklifEmail } from '../lib/emailjs';

/* ─── Sabitler ────────────────────────────────────────────── */
const CAT_MAP = Object.fromEntries(CATEGORIES.map((c) => [c.slug, c.name]));

const BUDGET_LABELS: Record<string, string> = {
  '50k_alti':  '50.000 ₺ altı',
  '50k_100k':  '50.000 – 100.000 ₺',
  '100k_250k': '100.000 – 250.000 ₺',
  '250k_ustu': '250.000 ₺ üzeri',
};

/* ─── Tipler ──────────────────────────────────────────────── */
interface TalepData {
  kategori: string;
  sehir: string;
  ilce: string;
  butce: string;
  metrekare: string;
  aciklama: string;
  teslimTarihi: string;
  ad: string;
  telefon: string;
  email: string;
  status: string;
  firmaKabulEdenler: string[];
}

interface BildirimWithTalep {
  id: string;
  talepId: string;
  firmaId: string;
  status: 'beklemede' | 'kabul' | 'red';
  tarih: { seconds: number } | null;
  talep: TalepData | null;
}

type FilterTab = 'beklemede' | 'kabul' | 'red';
type PanelTab = 'panel' | 'rehber';

interface FirmaData {
  name?: string;
  firmaAdi?: string;
  city?: string;
  sehir?: string;
  category?: string;
  kategoriler?: string[];
  phone?: string;
  eposta?: string;
  status?: string;
}

/* ─── Teklif modal state ─────────────────────────────────── */
interface TeklifForm {
  fiyat: string;
  teslimSuresi: string;
  aciklama: string;
}

/* ─── Acil Satış form state (per-ilan) ───────────────────── */
interface AcilForm {
  enabled: boolean;
  fiyat: string;
  bitis: string;
  neden: string;
}

/* ─── Rehber Adım Kartı ──────────────────────────────────── */
function StepCard({ done, step, title, desc, hint, action, icon, t }: {
  done: boolean;
  step: number;
  title: string;
  desc: string;
  hint?: string;
  action?: React.ReactNode;
  icon: React.ReactNode;
  t: (key: string) => string;
}) {
  return (
    <div className={`bg-white rounded-2xl border shadow-sm p-5 flex items-start gap-4 transition ${
      done ? 'border-emerald-200 bg-emerald-50/30' : 'border-gray-100'
    }`}>
      {/* Tik / Daire */}
      <div className={`flex-shrink-0 w-9 h-9 rounded-full flex items-center justify-center ${
        done ? 'bg-emerald-100 text-emerald-600' : 'bg-amber-100 text-amber-600'
      }`}>
        {done ? <CheckCircle className="w-5 h-5" /> : <Circle className="w-5 h-5" />}
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`text-xs font-medium px-1.5 py-0.5 rounded ${
            done ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-100 text-gray-500'
          }`}>
            {t('rehber.step')} {step}
          </span>
          <h3 className={`font-semibold text-sm ${done ? 'text-gray-400' : 'text-gray-900'}`}>{title}</h3>
        </div>
        <p className={`text-xs mt-1 ${done ? 'text-gray-400' : 'text-gray-600'}`}>{desc}</p>
        {hint && <p className="text-xs mt-1 text-blue-600 italic">{hint}</p>}
        {action && <div className="mt-2">{action}</div>}
      </div>

      <div className={`flex-shrink-0 ${done ? 'text-emerald-400' : 'text-gray-300'}`}>
        {icon}
      </div>
    </div>
  );
}

/* ─── Sayfa ───────────────────────────────────────────────── */
export default function FirmaPaneliPage() {
  const navigate                    = useNavigate();
  const { currentUser, role, loading } = useAuth();
  const { t }                       = useLanguage();
  const [bildirimler, setBildirimler] = useState<BildirimWithTalep[]>([]);
  const [dataLoading, setDataLoading] = useState(true);
  const [filter,      setFilter]      = useState<FilterTab>('beklemede');
  const [expanded,    setExpanded]    = useState<Set<string>>(new Set());
  const [processing,  setProcessing]  = useState<string | null>(null);
  /* Talep cache: daha önce çekilen talepları saklar, snapshot güncellemelerinde
     yeniden Firestore'a gitmez — N+1 sorguyu O(yeni) okumaya düşürür. */
  const talepCache = useRef<Record<string, TalepData>>({});

  /* Hızlı Teklif modal */
  const [teklifModal, setTeklifModal] = useState<BildirimWithTalep | null>(null);
  const [teklifForm, setTeklifForm]   = useState<TeklifForm>({ fiyat: '', teslimSuresi: '1-2 hafta', aciklama: '' });
  const [teklifSending, setTeklifSending] = useState(false);

  /* Firma verisi + panel sekmesi */
  const [firmaData, setFirmaData] = useState<FirmaData | null>(null);
  const [panelTab, setPanelTab]   = useState<PanelTab>('panel');

  /* İlanlarım */
  const [firmaIlanlar,  setFirmaIlanlar]  = useState<Ilan[]>([]);
  const [acilForms,     setAcilForms]     = useState<Record<string, AcilForm>>({});
  const [acilSaving,    setAcilSaving]    = useState<string | null>(null);
  const [stokSaving,    setStokSaving]    = useState<string | null>(null);
  const [yenileSaving,  setYenileSaving]  = useState<string | null>(null);
  const [ilanLimit,     setIlanLimit]     = useState(3);

  /* ── Auth guard ─────────────────────────────────────────── */
  useEffect(() => {
    if (!loading && role !== 'seller') {
      navigate('/', { replace: true });
    }
  }, [role, loading, navigate]);

  /* ── Firma profili ──────────────────────────────────────── */
  useEffect(() => {
    if (!currentUser || role !== 'seller') return;
    const q = query(collection(db, 'firms'), where('userId', '==', currentUser.uid));
    const unsub = onSnapshot(q, (snap) => {
      if (!snap.empty) {
        const data = snap.docs[0].data() as FirmaData;
        setFirmaData(data);
        if (data.status !== 'approved') setPanelTab('rehber');
      } else {
        setFirmaData(null);
      }
    });
    return unsub;
  }, [currentUser, role]);

  /* ── Firma ilanları ──────────────────────────────────────── */
  const firstIlanLoad = useRef(true);
  useEffect(() => {
    if (!currentUser || role !== 'seller') return;
    const q = query(collection(db, 'ilanlar'), where('firmaId', '==', currentUser.uid));
    const unsub = onSnapshot(q, (snap) => {
      const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() } as Ilan));
      if (firstIlanLoad.current && docs.length === 0) {
        setPanelTab('rehber');
        firstIlanLoad.current = false;
      } else {
        firstIlanLoad.current = false;
      }
      setFirmaIlanlar(docs);
      setAcilForms((prev) => {
        const next = { ...prev };
        docs.forEach((ilan) => {
          if (!next[ilan.id]) {
            next[ilan.id] = {
              enabled: ilan.acilSatis ?? false,
              fiyat:   ilan.acilSatisFiyat ? String(ilan.acilSatisFiyat) : '',
              bitis:   ilan.acilSatisBitis
                ? new Date(ilan.acilSatisBitis.seconds * 1000).toISOString().slice(0, 10)
                : '',
              neden:   ilan.acilSatisNedeni ?? '',
            };
          }
        });
        return next;
      });
    });
    return unsub;
  }, [currentUser, role]);

  /* ── Bildirimler ─────────────────────────────────────────── */
  useEffect(() => {
    if (!currentUser || role !== 'seller') return;

    const q = query(
      collection(db, 'bildirimler'),
      where('firmaId', '==', currentUser.uid),
    );

    const unsub = onSnapshot(q, async (snap) => {
      const docs = snap.docs.map((d) => ({
        id: d.id,
        ...d.data(),
      })) as BildirimWithTalep[];

      /* Talep verilerini çek — sadece cache'de olmayanlar */
      const talepIds  = [...new Set(docs.map((b) => b.talepId))];
      const missingIds = talepIds.filter((id) => !talepCache.current[id]);

      if (missingIds.length > 0) {
        await Promise.all(
          missingIds.map(async (talepId) => {
            const talepSnap = await getDoc(doc(db, 'taleplar', talepId));
            if (talepSnap.exists()) {
              talepCache.current[talepId] = talepSnap.data() as TalepData;
            }
          }),
        );
      }

      setBildirimler(
        docs.map((b) => ({ ...b, talep: talepCache.current[b.talepId] ?? null })),
      );
      setDataLoading(false);
    });

    return unsub;
  }, [currentUser, role]);

  /* ── İlan limiti ─────────────────────────────────────────── */
  useEffect(() => {
    getDoc(doc(db, 'settings', 'limits')).then((snap) => {
      if (snap.exists()) {
        const data = snap.data() as { ilanLimit?: number };
        if (data.ilanLimit) setIlanLimit(data.ilanLimit);
      }
    }).catch(() => { /* varsayılan 3 kullan */ });
  }, []);

  /* ── Kabul Et ───────────────────────────────────────────── */
  const handleKabul = async (bildirim: BildirimWithTalep) => {
    setProcessing(bildirim.id);
    try {
      await updateDoc(doc(db, 'bildirimler', bildirim.id), { status: 'kabul' });
      await updateDoc(doc(db, 'taleplar', bildirim.talepId), {
        firmaKabulEdenler: arrayUnion(currentUser!.uid),
      });
      toast.success(t('firmaPanel.acceptSuccess'));
    } catch {
      toast.error(t('firmaPanel.opError'));
    } finally {
      setProcessing(null);
    }
  };

  /* ── Reddet ─────────────────────────────────────────────── */
  const handleReddet = async (bildirimId: string) => {
    setProcessing(bildirimId);
    try {
      await updateDoc(doc(db, 'bildirimler', bildirimId), { status: 'red' });
      toast.info(t('firmaPanel.rejectSuccess'));
    } catch {
      toast.error(t('firmaPanel.opError'));
    } finally {
      setProcessing(null);
    }
  };

  /* ── Hızlı Teklif Gönder ──────────────────────────────── */
  const handleTeklifGonder = async () => {
    if (!teklifModal || !teklifModal.talep || !currentUser) return;
    const fiyat = Number(teklifForm.fiyat);
    if (!fiyat || fiyat <= 0) { toast.error(t('teklif.validPrice')); return; }
    if (!teklifForm.aciklama.trim()) { toast.error(t('teklif.validDesc')); return; }

    setTeklifSending(true);
    try {
      // Firma adını al
      const firmaSnap = await getDoc(doc(db, 'firms', currentUser.uid));
      const firmaAdi = firmaSnap.exists()
        ? (firmaSnap.data().firmaAdi || firmaSnap.data().name || 'Firma')
        : 'Firma';

      // teklifler koleksiyonuna kaydet
      await addDoc(collection(db, 'teklifler'), {
        talepId:      teklifModal.talepId,
        firmaId:      currentUser.uid,
        firmaAdi,
        musteri: {
          ad:    teklifModal.talep.ad,
          email: teklifModal.talep.email,
          telefon: teklifModal.talep.telefon,
        },
        fiyat,
        aciklama:     teklifForm.aciklama.trim(),
        teslimSuresi: teklifForm.teslimSuresi,
        durum:        'beklemede',
        tarih:        serverTimestamp(),
      });

      // Bildirim durumunu kabul yap
      await updateDoc(doc(db, 'bildirimler', teklifModal.id), { status: 'kabul' });
      await updateDoc(doc(db, 'taleplar', teklifModal.talepId), {
        firmaKabulEdenler: arrayUnion(currentUser.uid),
      });

      // E-posta bildirimi
      sendTeklifEmail({
        firmaAdi,
        fiyat,
        teslimSuresi: teklifForm.teslimSuresi,
        aciklama:     teklifForm.aciklama.trim(),
        musteriAd:    teklifModal.talep.ad,
        musteriEmail: teklifModal.talep.email,
        talepId:      teklifModal.talepId,
      }).catch(() => { /* sessizce geç */ });

      toast.success(t('teklif.sent'));
      setTeklifModal(null);
      setTeklifForm({ fiyat: '', teslimSuresi: '1-2 hafta', aciklama: '' });
    } catch {
      toast.error(t('firmaPanel.opError'));
    } finally {
      setTeklifSending(false);
    }
  };

  /* ── Acil Satış kaydet ───────────────────────────────────── */
  const handleAcilSave = async (ilan: Ilan) => {
    const form = acilForms[ilan.id];
    if (!form) return;
    const fiyat = Number(form.fiyat);
    if (!form.bitis) { toast.error(t('ilanOlustur.acilBitisRequired')); return; }
    if (!fiyat || fiyat <= 0) { toast.error(t('acilSatis.validPrice')); return; }
    if (fiyat >= ilan.fiyat) { toast.error(t('acilSatis.priceLow')); return; }
    const bitisDate = new Date(form.bitis + 'T23:59:59');
    if (bitisDate <= new Date()) { toast.error(t('ilanOlustur.acilBitisFuture')); return; }
    setAcilSaving(ilan.id);
    try {
      await updateDoc(doc(db, 'ilanlar', ilan.id), {
        acilSatis:       true,
        acilSatisFiyat:  fiyat,
        acilSatisBitis:  Timestamp.fromDate(bitisDate),
        acilSatisNedeni: form.neden || null,
      });
      toast.success(t('acilSatis.activatedMsg'));
    } catch {
      toast.error(t('firmaPanel.saveError'));
    } finally {
      setAcilSaving(null);
    }
  };

  const handleAcilKaldir = async (ilanId: string) => {
    setAcilSaving(ilanId);
    try {
      await updateDoc(doc(db, 'ilanlar', ilanId), {
        acilSatis:       false,
        acilSatisFiyat:  null,
        acilSatisBitis:  null,
        acilSatisNedeni: null,
      });
      setAcilForms((prev) => ({
        ...prev,
        [ilanId]: { enabled: false, fiyat: '', bitis: '', neden: '' },
      }));
      toast.info(t('acilSatis.removedMsg'));
    } catch {
      toast.error(t('firmaPanel.opError'));
    } finally {
      setAcilSaving(null);
    }
  };

  /* ── Stok Durumu güncelle ───────────────────────────────── */
  const handleStokChange = async (ilanId: string, stokDurumu: 'var' | 'tedarik' | 'yok') => {
    setStokSaving(ilanId);
    try {
      await updateDoc(doc(db, 'ilanlar', ilanId), { stokDurumu });
      toast.success('Stok durumu güncellendi.');
    } catch {
      toast.error(t('firmaPanel.opError'));
    } finally {
      setStokSaving(null);
    }
  };

  /* ── İlan Yenile ────────────────────────────────────────── */
  const handleYenile = async (ilanId: string) => {
    setYenileSaving(ilanId);
    try {
      await updateDoc(doc(db, 'ilanlar', ilanId), {
        ilanBitis:       Timestamp.fromDate(new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)),
        yenilenmeSayisi: increment(1),
        aktif:           true,
      });
      toast.success(t('ilanSuresi.yenilendi'));
    } catch {
      toast.error(t('ilanSuresi.yenileHata'));
    } finally {
      setYenileSaving(null);
    }
  };

  /* ── Expand toggle ──────────────────────────────────────── */
  const toggleExpand = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  /* ── Loading / guard ────────────────────────────────────── */
  if (loading || (role !== 'seller' && !loading)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white">
        <div className="w-8 h-8 border-4 border-emerald-200 border-t-emerald-600 rounded-full animate-spin" />
      </div>
    );
  }

  /* ── Veriler ─────────────────────────────────────────────── */
  const counts = {
    beklemede: bildirimler.filter((b) => b.status === 'beklemede').length,
    kabul:     bildirimler.filter((b) => b.status === 'kabul').length,
    red:       bildirimler.filter((b) => b.status === 'red').length,
  };

  const filtered = bildirimler.filter((b) => b.status === filter);

  const tabCls = (tab: FilterTab) =>
    `px-4 py-2 rounded-full text-xs font-semibold transition ${
      filter === tab
        ? 'bg-emerald-600 text-white shadow-sm'
        : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
    }`;

  const formatDate = (tarih: { seconds: number } | null) => {
    if (!tarih) return '—';
    return new Date(tarih.seconds * 1000).toLocaleDateString('tr-TR');
  };

  /* ── Render ─────────────────────────────────────────────── */
  return (
    <div className="flex flex-col min-h-screen">
      <SEOMeta noindex
        title="Firma Paneli"
        description="ModülerPazar firma paneli. İlanlarınızı, tekliflerinizi ve talepleri yönetin."
        url="/firma-paneli"
      />
      <Header />

      <main className="flex-1 bg-gray-50 py-10">
        <div className="max-w-4xl mx-auto px-4">

          {/* Başlık */}
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 bg-emerald-100 rounded-xl flex items-center justify-center">
              <Building2 className="w-5 h-5 text-emerald-700" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-gray-900">{t('firmaPanel.title')}</h1>
              <p className="text-sm text-gray-500">{t('firmaPanel.subtitle')}</p>
            </div>
          </div>

          {/* Panel / Rehber sekmeleri */}
          <div className="flex gap-2 mb-6">
            <button
              onClick={() => setPanelTab('panel')}
              className={`px-4 py-2 rounded-full text-xs font-semibold transition ${
                panelTab === 'panel' ? 'bg-emerald-600 text-white shadow-sm' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              <Bell className="w-3.5 h-3.5 inline mr-1" />
              {t('rehber.panelTab')}
            </button>
            <button
              onClick={() => setPanelTab('rehber')}
              className={`px-4 py-2 rounded-full text-xs font-semibold transition ${
                panelTab === 'rehber' ? 'bg-blue-600 text-white shadow-sm' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5 inline mr-1" />
              {t('rehber.tabTitle')}
            </button>
          </div>

          {/* ── Başlangıç Rehberi ─────────────────────────────── */}
          {panelTab === 'rehber' && (() => {
            const profilOk = !!(firmaData && (firmaData.name || firmaData.firmaAdi) && (firmaData.city || firmaData.sehir) && (firmaData.category || (firmaData.kategoriler && firmaData.kategoriler.length > 0)) && (firmaData.phone || firmaData.eposta));
            const ilanOk = firmaIlanlar.length > 0;
            const gorselOk = firmaIlanlar.some((ilan) => ilan.gorseller && ilan.gorseller.length > 0);
            const talepOk = bildirimler.length > 0;
            const haritaOk = firmaData?.status === 'approved';

            const steps = [profilOk, ilanOk, gorselOk, talepOk, haritaOk];
            const completed = steps.filter(Boolean).length;
            const total = steps.length;
            const pct = Math.round((completed / total) * 100);

            const motivation = completed === 0
              ? t('rehber.motivation0')
              : completed < total
              ? t('rehber.motivationMid').replace('{n}', String(total - completed))
              : t('rehber.motivationDone');

            return (
              <div className="space-y-4 mb-6">
                {/* Motivasyon + ilerleme */}
                <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6">
                  <p className="text-sm font-medium text-gray-700 mb-3">{motivation}</p>
                  <div className="flex items-center gap-3">
                    <div className="flex-1 h-2.5 bg-gray-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-emerald-500 rounded-full transition-all duration-500"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="text-xs font-semibold text-gray-500">{completed}/{total}</span>
                  </div>
                </div>

                {/* Adım 1 — Firma Profili */}
                <StepCard
                  done={profilOk}
                  step={1}
                  title={t('rehber.step1Title')}
                  desc={profilOk ? t('rehber.step1Done') : t('rehber.step1Desc')}
                  action={!profilOk ? (
                    <Link to="/satici-formu" className="text-xs bg-amber-500 text-white px-3 py-1.5 rounded-lg hover:bg-amber-600 transition font-medium">
                      {t('rehber.editProfile')}
                    </Link>
                  ) : undefined}
                  icon={<User className="w-5 h-5" />}
                  t={t}
                />

                {/* Adım 2 — İlk İlan */}
                <StepCard
                  done={ilanOk}
                  step={2}
                  title={t('rehber.step2Title')}
                  desc={ilanOk ? t('rehber.step2Done') : t('rehber.step2Desc')}
                  action={!ilanOk ? (
                    <Link to="/ilan-olustur" className="text-xs bg-amber-500 text-white px-3 py-1.5 rounded-lg hover:bg-amber-600 transition font-medium">
                      {t('rehber.createListing')}
                    </Link>
                  ) : undefined}
                  icon={<Package className="w-5 h-5" />}
                  t={t}
                />

                {/* Adım 3 — Görseller */}
                <StepCard
                  done={gorselOk}
                  step={3}
                  title={t('rehber.step3Title')}
                  desc={gorselOk ? t('rehber.step3Done') : t('rehber.step3Desc')}
                  hint={!gorselOk ? t('rehber.step3Hint') : undefined}
                  icon={<Image className="w-5 h-5" />}
                  t={t}
                />

                {/* Adım 4 — Teklif Talepleri */}
                <StepCard
                  done={talepOk}
                  step={4}
                  title={t('rehber.step4Title')}
                  desc={talepOk ? t('rehber.step4Done') : t('rehber.step4Desc')}
                  action={!talepOk ? (
                    <button onClick={() => setPanelTab('panel')} className="text-xs bg-amber-500 text-white px-3 py-1.5 rounded-lg hover:bg-amber-600 transition font-medium">
                      {t('rehber.goToRequests')}
                    </button>
                  ) : undefined}
                  icon={<Bell className="w-5 h-5" />}
                  t={t}
                />

                {/* Adım 5 — Harita */}
                <StepCard
                  done={haritaOk}
                  step={5}
                  title={t('rehber.step5Title')}
                  desc={haritaOk ? t('rehber.step5Done') : t('rehber.step5Desc')}
                  icon={<Map className="w-5 h-5" />}
                  t={t}
                />
              </div>
            );
          })()}

          {panelTab === 'panel' && <>
          {/* İstatistik kartları */}
          <div className="grid grid-cols-3 gap-3 mb-6">
            {[
              { label: t('firmaPanel.tab.new'),      count: counts.beklemede, color: 'text-amber-600', bg: 'bg-amber-50 border-amber-200' },
              { label: t('firmaPanel.tab.accepted'), count: counts.kabul,     color: 'text-emerald-600', bg: 'bg-emerald-50 border-emerald-200' },
              { label: t('firmaPanel.tab.rejected'), count: counts.red,       color: 'text-gray-500',    bg: 'bg-gray-50 border-gray-200' },
            ].map((s) => (
              <div key={s.label} className={`border rounded-xl p-4 text-center ${s.bg}`}>
                <p className={`text-2xl font-bold ${s.color}`}>{s.count}</p>
                <p className="text-xs text-gray-500 mt-0.5">{s.label}</p>
              </div>
            ))}
          </div>

          {/* ── İlanlarım ─────────────────────────────────── */}
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm mb-6 overflow-hidden">
              <div className="px-5 py-4 border-b border-gray-100 flex items-center gap-2 flex-wrap">
                <Package className="w-4 h-4 text-emerald-600" />
                <h2 className="font-semibold text-gray-800 text-sm">{t('firmaPanel.myListings')}</h2>
                <span className={`ml-auto text-xs font-medium px-2 py-0.5 rounded-full ${
                  firmaIlanlar.length >= ilanLimit
                    ? 'bg-red-100 text-red-600'
                    : 'bg-gray-100 text-gray-400'
                }`}>
                  {firmaIlanlar.length} / {ilanLimit} {t('common.listings')}
                </span>
                {firmaIlanlar.length < ilanLimit ? (
                  <Link
                    to="/ilan-olustur"
                    className="text-xs bg-emerald-600 text-white px-3 py-1.5 rounded-lg hover:bg-emerald-700 transition font-medium flex items-center gap-1"
                  >
                    <span>+</span> {t('firmaPanel.newListingLabel')}
                  </Link>
                ) : (
                  <span
                    title={t('firmaPanel.limitReached')}
                    className="text-xs bg-gray-200 text-gray-400 px-3 py-1.5 rounded-lg cursor-not-allowed font-medium flex items-center gap-1"
                  >
                    + {t('firmaPanel.newListingLabel')}
                  </span>
                )}
              </div>
              {firmaIlanlar.length >= ilanLimit && (
                <div className="mx-5 mt-4 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-sm">
                  <p className="font-semibold text-amber-800">{t('firmaPanel.limitReached')}</p>
                  <p className="text-amber-700 text-xs mt-0.5">
                    {t('firmaPanel.limitFree')} {ilanLimit} {t('firmaPanel.limitUnit')}
                  </p>
                </div>
              )}
              {firmaIlanlar.length === 0 && (
                <div className="py-10 text-center text-sm text-gray-400">
                  <Package className="w-8 h-8 mx-auto mb-2 text-gray-200" />
                  {t('firmaPanel.noListings')}
                </div>
              )}
              <div className="divide-y divide-gray-100">
                {firmaIlanlar.map((ilan) => {
                  const form   = acilForms[ilan.id] ?? { enabled: false, fiyat: '', bitis: '', neden: '' };
                  const isBusy = acilSaving === ilan.id;
                  const today  = new Date().toISOString().slice(0, 10);

                  const ilanBitisDays = ilan.ilanBitis
                    ? Math.ceil((ilan.ilanBitis.seconds * 1000 - Date.now()) / 86400000)
                    : null;

                  return (
                    <div key={ilan.id} className="p-4">
                      {/* Başlık satırı */}
                      <div className="flex items-start justify-between gap-3 flex-wrap">
                        <div className="min-w-0">
                          <p className="font-medium text-gray-800 text-sm leading-snug truncate max-w-xs">{ilan.baslik}</p>
                          <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                            <p className="text-xs text-gray-400">{formatFiyat(ilan.fiyat)}</p>
                            {ilan.status === 'pending' && (
                              <span className="text-xs font-semibold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full">{t('ilanSuresi.pendingBadge')}</span>
                            )}
                            {ilanBitisDays !== null && ilan.status !== 'pending' && (
                              ilanBitisDays <= 0
                                ? <span className="text-xs font-semibold text-red-600 bg-red-50 border border-red-200 px-2 py-0.5 rounded-full">{t('ilanSuresi.expiredBadge')}</span>
                                : ilanBitisDays <= 7
                                ? <span className="text-xs font-semibold text-amber-600 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">⚠️ {ilanBitisDays} {t('ilanSuresi.daysLeft')}</span>
                                : <span className="text-xs text-gray-400">{ilanBitisDays} {t('ilanSuresi.daysLeft')}</span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 flex-shrink-0">
                          {/* Yenile butonu */}
                          {ilanBitisDays !== null && (
                            <button
                              onClick={() => handleYenile(ilan.id)}
                              disabled={yenileSaving === ilan.id}
                              className="text-xs border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1 rounded-lg transition disabled:opacity-60 flex items-center gap-1"
                              title={t('ilanSuresi.yenileTooltip')}
                            >
                              {yenileSaving === ilan.id
                                ? <span className="w-3 h-3 border border-emerald-400 border-t-transparent rounded-full animate-spin" />
                                : '🔄'
                              }
                              {t('ilanSuresi.yenileLabel')}
                            </button>
                          )}
                        <label className="flex items-center gap-2 cursor-pointer flex-shrink-0">
                          <input
                            type="checkbox"
                            checked={form.enabled}
                            onChange={(e) => {
                              const enabled = e.target.checked;
                              setAcilForms((prev) => ({
                                ...prev,
                                [ilan.id]: { ...form, enabled },
                              }));
                              if (!enabled) handleAcilKaldir(ilan.id);
                            }}
                            className="w-4 h-4 rounded text-red-600 border-gray-300 focus:ring-red-500"
                          />
                          <span className="text-sm font-medium text-gray-700">{t('firmaPanel.acilToggle')}</span>
                        </label>
                        </div>
                      </div>

                      {/* Stok Durumu */}
                      <div className="mt-2 flex items-center gap-2 flex-wrap">
                        <span className="text-xs text-gray-500 font-medium">Stok:</span>
                        {([
                          { value: 'var',     label: 'Stokta Var',         cls: 'border-green-400 bg-green-50 text-green-700'   },
                          { value: 'tedarik', label: 'Tedarik Bekleniyor', cls: 'border-yellow-400 bg-yellow-50 text-yellow-700' },
                          { value: 'yok',     label: 'Stok Yok',           cls: 'border-gray-400 bg-gray-100 text-gray-500'     },
                        ] as const).map(({ value, label, cls }) => (
                          <button
                            key={value}
                            type="button"
                            disabled={stokSaving === ilan.id}
                            onClick={() => (ilan.stokDurumu ?? 'var') !== value && handleStokChange(ilan.id, value)}
                            className={`border rounded-md px-2 py-0.5 text-xs font-medium transition disabled:opacity-60 ${
                              (ilan.stokDurumu ?? 'var') === value
                                ? cls
                                : 'border-gray-200 text-gray-400 hover:border-gray-300'
                            }`}
                          >
                            {stokSaving === ilan.id && (ilan.stokDurumu ?? 'var') !== value ? '…' : label}
                          </button>
                        ))}
                      </div>

                      {/* Acil form — sadece enabled ise */}
                      {form.enabled && (
                        <div className="mt-3 bg-red-50 border border-red-100 rounded-xl p-4 space-y-3">
                          {/* Önizleme badge */}
                          <div className="flex items-center gap-2">
                            <span className="inline-flex items-center gap-1 bg-red-600 text-white text-xs font-bold px-2 py-1 rounded-md animate-pulse">
                              {t('acilSatis.badge')}
                              {form.fiyat && ` — ${Number(form.fiyat).toLocaleString('tr-TR')} ₺`}
                            </span>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {/* Acil fiyat */}
                            <div>
                              <label className="block text-xs font-medium text-gray-700 mb-1">
                                {t('acilSatis.priceLabel')} <span className="text-red-500">*</span>
                              </label>
                              <input
                                type="number"
                                min={1}
                                max={ilan.fiyat - 1}
                                value={form.fiyat}
                                onChange={(e) => setAcilForms((prev) => ({ ...prev, [ilan.id]: { ...form, fiyat: e.target.value } }))}
                                placeholder={`${t('firmaPanel.normalFiyat')} ${ilan.fiyat.toLocaleString('tr-TR')} ₺`}
                                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-400"
                              />
                            </div>
                            {/* Bitiş tarihi */}
                            <div>
                              <label className="block text-xs font-medium text-gray-700 mb-1">
                                {t('firmaPanel.acilBitisLabel')} <span className="text-red-500">*</span>
                              </label>
                              <input
                                type="date"
                                min={today}
                                value={form.bitis}
                                onChange={(e) => setAcilForms((prev) => ({ ...prev, [ilan.id]: { ...form, bitis: e.target.value } }))}
                                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-400"
                              />
                            </div>
                          </div>

                          {/* Neden */}
                          <div>
                            <label className="block text-xs font-medium text-gray-700 mb-1">{t('firmaPanel.acilNedenLabel')}</label>
                            <input
                              type="text"
                              value={form.neden}
                              onChange={(e) => setAcilForms((prev) => ({ ...prev, [ilan.id]: { ...form, neden: e.target.value } }))}
                              placeholder={t('firmaPanel.acilNedenPh')}
                              className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-400"
                            />
                          </div>

                          <div className="flex items-center gap-2 pt-1">
                            <button
                              onClick={() => handleAcilSave(ilan)}
                              disabled={isBusy}
                              className="flex items-center gap-1.5 bg-red-600 text-white text-sm px-4 py-2 rounded-lg hover:bg-red-700 transition disabled:opacity-60 font-medium"
                            >
                              {isBusy
                                ? <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                : <AlertTriangle className="w-3.5 h-3.5" />
                              }
                              {t('common.save')}
                            </button>
                            <p className="text-xs text-gray-400">{t('firmaPanel.normalFiyat')} {formatFiyat(ilan.fiyat)}</p>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

          {/* Filtre sekmeleri */}
          <div className="flex gap-2 mb-4">
            <button onClick={() => setFilter('beklemede')} className={tabCls('beklemede')}>
              {t('firmaPanel.tab.new')} {counts.beklemede > 0 && `(${counts.beklemede})`}
            </button>
            <button onClick={() => setFilter('kabul')} className={tabCls('kabul')}>
              {t('firmaPanel.tab.accepted')} {counts.kabul > 0 && `(${counts.kabul})`}
            </button>
            <button onClick={() => setFilter('red')} className={tabCls('red')}>
              {t('firmaPanel.tab.rejected')}
            </button>
          </div>

          {/* İçerik */}
          {dataLoading ? (
            <div className="py-16 text-center">
              <div className="w-8 h-8 border-4 border-emerald-200 border-t-emerald-600 rounded-full animate-spin mx-auto" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm py-16 text-center">
              <Bell className="w-10 h-10 text-gray-300 mx-auto mb-3" />
              <p className="text-gray-500 text-sm">
                {filter === 'beklemede' ? t('firmaPanel.noNew') :
                 filter === 'kabul'     ? t('firmaPanel.noAccepted') :
                                          t('firmaPanel.noRejected')}
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {filtered.map((bildirim) => {
                const talep    = bildirim.talep;
                const isOpen   = expanded.has(bildirim.id);
                const isKabul  = bildirim.status === 'kabul';
                const isBusy   = processing === bildirim.id;

                return (
                  <div
                    key={bildirim.id}
                    className={`bg-white rounded-2xl border shadow-sm overflow-hidden ${
                      isKabul ? 'border-emerald-200' : 'border-gray-100'
                    }`}
                  >
                    {/* Kart başlığı */}
                    <div className="p-5">
                      <div className="flex items-start justify-between gap-3 flex-wrap">
                        <div className="flex flex-wrap gap-2 items-center">
                          {/* Kategori */}
                          <span className="inline-flex items-center gap-1 text-xs font-medium bg-blue-50 text-blue-700 px-2.5 py-1 rounded-full">
                            <Tag className="w-3 h-3" />
                            {talep ? CAT_MAP[talep.kategori] ?? talep.kategori : '—'}
                          </span>
                          {/* Şehir */}
                          {talep?.sehir && (
                            <span className="inline-flex items-center gap-1 text-xs text-gray-500 bg-gray-100 px-2.5 py-1 rounded-full">
                              <MapPin className="w-3 h-3" />
                              {talep.sehir}{talep.ilce ? ` / ${talep.ilce}` : ''}
                            </span>
                          )}
                          {/* Bütçe */}
                          {talep?.butce && (
                            <span className="inline-flex items-center gap-1 text-xs text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full">
                              <Banknote className="w-3 h-3" />
                              {BUDGET_LABELS[talep.butce] ?? talep.butce}
                            </span>
                          )}
                          {/* Kabul rozeti */}
                          {isKabul && (
                            <span className="inline-flex items-center gap-1 text-xs text-emerald-700 bg-emerald-100 px-2.5 py-1 rounded-full font-semibold">
                              <CheckCircle className="w-3 h-3" /> {t('firmaPanel.accepted')}
                            </span>
                          )}
                        </div>

                        {/* Tarih */}
                        <p className="text-xs text-gray-400">{formatDate(bildirim.tarih)}</p>
                      </div>

                      {/* Açıklama */}
                      {talep?.aciklama && (
                        <p className="mt-3 text-sm text-gray-600 line-clamp-2 leading-relaxed">
                          {talep.aciklama}
                        </p>
                      )}

                      {/* Metrekare / teslim */}
                      {(talep?.metrekare || talep?.teslimTarihi) && (
                        <div className="mt-2 flex flex-wrap gap-3 text-xs text-gray-400">
                          {talep.metrekare && (
                            <span><strong className="text-gray-600">{t('firmaPanel.detailSize')}</strong> {talep.metrekare}</span>
                          )}
                          {talep.teslimTarihi && (
                            <span><strong className="text-gray-600">{t('firmaPanel.detailDelivery')}</strong> {talep.teslimTarihi}</span>
                          )}
                        </div>
                      )}

                      {/* Kabul → Müşteri bilgileri */}
                      {isKabul && talep && (
                        <div className="mt-4 bg-emerald-50 border border-emerald-200 rounded-xl p-4">
                          <p className="text-xs font-bold text-emerald-800 uppercase tracking-wide mb-3 flex items-center gap-1.5">
                            <User className="w-3.5 h-3.5" />
                            {t('firmaPanel.contactTitle')}
                          </p>
                          <div className="space-y-2">
                            <p className="flex items-center gap-2 text-sm text-gray-700">
                              <User className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                              <strong>{talep.ad}</strong>
                            </p>
                            <a
                              href={`tel:${talep.telefon}`}
                              className="flex items-center gap-2 text-sm text-emerald-700 hover:underline"
                            >
                              <Phone className="w-4 h-4 flex-shrink-0" />
                              {talep.telefon}
                            </a>
                            <a
                              href={`mailto:${talep.email}`}
                              className="flex items-center gap-2 text-sm text-emerald-700 hover:underline"
                            >
                              <Mail className="w-4 h-4 flex-shrink-0" />
                              {talep.email}
                            </a>
                          </div>
                        </div>
                      )}

                      {/* Detay aç/kapat */}
                      <button
                        onClick={() => toggleExpand(bildirim.id)}
                        className="mt-3 flex items-center gap-1 text-xs text-gray-400 hover:text-gray-600 transition"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        {isOpen ? t('firmaPanel.hideDetails') : t('firmaPanel.showDetails')}
                        {isOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </button>

                      {/* Genişletilmiş detay */}
                      {isOpen && talep && (
                        <div className="mt-3 bg-gray-50 rounded-xl p-4 text-sm text-gray-600 space-y-1.5">
                          <p><strong>{t('firmaPanel.detailCategory')}</strong> {CAT_MAP[talep.kategori] ?? talep.kategori}</p>
                          <p><strong>{t('firmaPanel.detailCity')}</strong> {talep.sehir}{talep.ilce ? ` — ${talep.ilce}` : ''}</p>
                          <p><strong>{t('firmaPanel.detailBudget')}</strong> {BUDGET_LABELS[talep.butce] ?? talep.butce}</p>
                          {talep.metrekare  && <p><strong>{t('firmaPanel.detailSize')}</strong> {talep.metrekare}</p>}
                          {talep.teslimTarihi && <p><strong>{t('firmaPanel.detailDelivery')}</strong> {talep.teslimTarihi}</p>}
                          <p><strong>{t('firmaPanel.detailDesc')}</strong> {talep.aciklama}</p>
                        </div>
                      )}
                    </div>

                    {/* Eylem butonları — sadece beklemede */}
                    {bildirim.status === 'beklemede' && (
                      <div className="border-t border-gray-100 px-5 py-3 flex gap-3 bg-gray-50 flex-wrap">
                        <button
                          onClick={() => {
                            setTeklifModal(bildirim);
                            setTeklifForm({ fiyat: '', teslimSuresi: '1-2 hafta', aciklama: '' });
                          }}
                          disabled={isBusy}
                          className="flex-1 flex items-center justify-center gap-2 bg-blue-600 text-white text-sm py-2 rounded-lg font-medium hover:bg-blue-700 transition disabled:opacity-50"
                        >
                          <Send className="w-4 h-4" />
                          {t('teklif.quickOffer')}
                        </button>
                        <button
                          onClick={() => handleKabul(bildirim)}
                          disabled={isBusy}
                          className="flex-1 flex items-center justify-center gap-2 bg-emerald-600 text-white text-sm py-2 rounded-lg font-medium hover:bg-emerald-700 transition disabled:opacity-50"
                        >
                          {isBusy
                            ? <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                            : <CheckCircle className="w-4 h-4" />
                          }
                          {t('firmaPanel.accept')}
                        </button>
                        <button
                          onClick={() => handleReddet(bildirim.id)}
                          disabled={isBusy}
                          className="flex items-center justify-center gap-2 border border-gray-300 text-gray-600 text-sm px-4 py-2 rounded-lg hover:bg-gray-100 transition disabled:opacity-50"
                        >
                          <XCircle className="w-4 h-4" />
                          {t('firmaPanel.reject')}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Bildirim ekranı alt yardımcı */}
          <div className="mt-8 bg-blue-50 border border-blue-100 rounded-xl p-4 text-sm text-blue-800">
            <strong>{t('firmaPanel.howTitle')}</strong> {t('firmaPanel.howDesc')}
          </div>

          <div className="mt-4 text-center">
            <Link to="/" className="text-sm text-gray-400 hover:text-emerald-600 transition">
              {t('firmaPanel.backHome')}
            </Link>
          </div>
          </>}
        </div>
      </main>

      <Footer />

      {/* ── Hızlı Teklif Modal ─────────────────────────────── */}
      {teklifModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md max-h-[90vh] overflow-y-auto">
            {/* Başlık */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
              <div className="flex items-center gap-2">
                <Send className="w-5 h-5 text-blue-600" />
                <h3 className="font-bold text-gray-900">{t('teklif.quickOffer')}</h3>
              </div>
              <button onClick={() => setTeklifModal(null)} className="p-1 hover:bg-gray-100 rounded-lg transition">
                <X className="w-5 h-5 text-gray-400" />
              </button>
            </div>

            {/* Talep özeti */}
            {teklifModal.talep && (
              <div className="mx-6 mt-4 bg-gray-50 rounded-xl p-3 text-xs text-gray-600 space-y-1">
                <p><strong>{t('firmaPanel.detailCategory')}</strong> {CAT_MAP[teklifModal.talep.kategori] ?? teklifModal.talep.kategori}</p>
                <p><strong>{t('firmaPanel.detailCity')}</strong> {teklifModal.talep.sehir}{teklifModal.talep.ilce ? ` — ${teklifModal.talep.ilce}` : ''}</p>
                <p><strong>{t('firmaPanel.detailBudget')}</strong> {BUDGET_LABELS[teklifModal.talep.butce] ?? teklifModal.talep.butce}</p>
                {teklifModal.talep.aciklama && <p><strong>{t('firmaPanel.detailDesc')}</strong> {teklifModal.talep.aciklama}</p>}
              </div>
            )}

            {/* Form */}
            <div className="px-6 py-4 space-y-4">
              {/* Fiyat */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">{t('teklif.price')} (₺)</label>
                <input
                  type="number"
                  min="0"
                  value={teklifForm.fiyat}
                  onChange={(e) => setTeklifForm((p) => ({ ...p, fiyat: e.target.value }))}
                  placeholder={t('teklif.pricePh')}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                />
              </div>

              {/* Teslim süresi */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  <Clock className="w-4 h-4 inline mr-1" />
                  {t('teklif.deliveryTime')}
                </label>
                <select
                  value={teklifForm.teslimSuresi}
                  onChange={(e) => setTeklifForm((p) => ({ ...p, teslimSuresi: e.target.value }))}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                >
                  <option value="1-2 hafta">1-2 {t('teklif.weeks')}</option>
                  <option value="2-4 hafta">2-4 {t('teklif.weeks')}</option>
                  <option value="1-2 ay">1-2 {t('teklif.months')}</option>
                  <option value="2-3 ay">2-3 {t('teklif.months')}</option>
                  <option value="3+ ay">3+ {t('teklif.months')}</option>
                </select>
              </div>

              {/* Açıklama */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">{t('teklif.description')}</label>
                <textarea
                  rows={3}
                  value={teklifForm.aciklama}
                  onChange={(e) => setTeklifForm((p) => ({ ...p, aciklama: e.target.value }))}
                  placeholder={t('teklif.descPh')}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none resize-none"
                />
              </div>
            </div>

            {/* Gönder */}
            <div className="px-6 pb-5 flex gap-3">
              <button
                onClick={handleTeklifGonder}
                disabled={teklifSending}
                className="flex-1 flex items-center justify-center gap-2 bg-blue-600 text-white py-2.5 rounded-lg font-medium hover:bg-blue-700 transition disabled:opacity-50"
              >
                {teklifSending
                  ? <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  : <Send className="w-4 h-4" />
                }
                {t('teklif.send')}
              </button>
              <button
                onClick={() => setTeklifModal(null)}
                className="px-4 py-2.5 border border-gray-300 text-gray-600 rounded-lg hover:bg-gray-50 transition text-sm"
              >
                {t('teklif.cancel')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
