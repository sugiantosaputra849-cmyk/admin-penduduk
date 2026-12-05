'use client';

import React, { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Resident,
  VillageProfile,
  KartuKeluargaData,
  AutoBackupConfig,
  BackupSnapshot,
  AdminCredentials,
  getAge,
  getKategoriUmur,
} from '@/types/resident';
import {
  DEFAULT_VILLAGE_PROFILE,
  INITIAL_RESIDENTS,
  DEFAULT_LOGO_DESA_SVG,
  DEFAULT_LOGO_KABUPATEN_SVG,
} from '@/lib/seed-data';
import { exportResidentsToExcel } from '@/lib/excel-helper';
import { db, testConnection } from '@/lib/firebase';
import { OperationType, buildFirestoreErrorInfo, handleFirestoreError } from '@/lib/firebase-errors';
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  setDoc,
  deleteDoc,
  writeBatch,
} from 'firebase/firestore';

interface SyncResult {
  success: boolean;
  message: string;
  residentsCount: number;
  backupsCount: number;
}

interface ResidentContextType {
  residents: Resident[];
  villageProfile: VillageProfile;
  activeTab: string;
  setActiveTab: (tab: string) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  selectedDusunFilter: string;
  setSelectedDusunFilter: (dusun: string) => void;

  // Real-time Cloud Sync status & actions
  isCloudSynced: boolean;
  isSyncing: boolean;
  cloudStatusText: string;
  lastCloudSyncAt: string | null;
  syncError: string | null;
  syncAllToFirebase: () => Promise<SyncResult>;

  // CRUD actions
  addResident: (data: Omit<Resident, 'id' | 'createdAt' | 'updatedAt'>) => Resident;
  updateResident: (id: string, data: Partial<Resident>) => void;
  deleteResident: (id: string) => void;
  importResidents: (imported: Resident[], mode: 'append' | 'overwrite') => void;
  updateVillageProfile: (data: Partial<VillageProfile>) => void;
  resetDatabase: () => void;

  // Backup & Recovery
  autoBackupConfig: AutoBackupConfig;
  updateAutoBackupConfig: (config: Partial<AutoBackupConfig>) => void;
  backupsList: BackupSnapshot[];
  createManualBackup: (label?: string) => BackupSnapshot;
  restoreBackup: (backupId: string) => boolean;
  deleteBackup: (backupId: string) => void;
  triggerExcelBackupNow: () => boolean;
  exportCloudBackupJson: () => void;
  importCloudBackupJson: (jsonString: string) => boolean;

  // Admin Authentication & Protection
  adminCredentials: AdminCredentials;
  isAdminLoggedIn: boolean;
  isAuthModalOpen: boolean;
  setIsAuthModalOpen: (open: boolean) => void;
  loginAdmin: (username: string, password: string) => boolean;
  logoutAdmin: () => void;
  updateAdminCredentials: (creds: Partial<AdminCredentials>) => void;
  requireAdmin: (action: () => void) => void;

  // Derived Statistics & KK list
  kartuKeluargaList: KartuKeluargaData[];
  stats: {
    totalPenduduk: number;
    lakiLaki: number;
    perempuan: number;
    jumlahKk: number;
    balita: number;
    anak: number;
    remaja: number;
    dewasa: number;
    lansia: number;
    dusunStats: { name: string; total: number; laki: number; perempuan: number }[];
    pendidikanStats: { name: string; count: number }[];
    pekerjaanStats: { name: string; count: number }[];
  };
}

const STORAGE_KEY_RESIDENTS = 'sipenduk_waihatu_residents_v1';
const STORAGE_KEY_PROFILE = 'sipenduk_waihatu_profile_v1';
const STORAGE_KEY_BACKUPS = 'sipenduk_waihatu_backups_v1';
const STORAGE_KEY_AUTOBACKUP_CONFIG = 'sipenduk_waihatu_autobackup_config_v1';
const STORAGE_KEY_ADMIN_CREDS = 'sipenduk_waihatu_admin_creds_v1';
const STORAGE_KEY_ADMIN_SESSION = 'sipenduk_waihatu_admin_session_v1';

const DEFAULT_AUTOBACKUP_CONFIG: AutoBackupConfig = {
  enabled: true,
  frequency: 'realtime',
  autoDownloadExcel: false,
  cloudSyncEnabled: true,
  lastBackupTime: '2026-01-01T00:00:00.000Z',
};

const DEFAULT_ADMIN_CREDENTIALS: AdminCredentials = {
  username: 'admin',
  password: 'admin',
};

function sanitizeId(rawId: string, fallbackPrefix = 'doc'): string {
  const cleaned = String(rawId || '')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .slice(0, 128);
  return cleaned.length > 0 ? cleaned : `${fallbackPrefix}-${Date.now()}`;
}

function clampStr(val: unknown, maxLen: number, fallback = ''): string {
  const s = typeof val === 'string' ? val : val !== undefined && val !== null ? String(val) : fallback;
  return s.slice(0, maxLen);
}

function sanitizeResident(r: Resident): Resident {
  const now = new Date().toISOString();
  const safeId = sanitizeId(r.id, 'res');
  const safeGender = r.jenisKelamin === 'Perempuan' ? 'Perempuan' : 'Laki-laki';
  const safeWarga = r.kewarganegaraan === 'WNA' ? 'WNA' : 'WNI';

  const clean: Resident = {
    id: safeId,
    nik: clampStr(r.nik, 32),
    noKk: clampStr(r.noKk, 32),
    nama: clampStr(r.nama, 200, 'Tanpa Nama') || 'Tanpa Nama',
    tempatLahir: clampStr(r.tempatLahir, 100, 'Waihatu'),
    tanggalLahir: clampStr(r.tanggalLahir, 32, '2000-01-01'),
    jenisKelamin: safeGender,
    agama: (clampStr(r.agama, 50, 'Kristen Protestan') || 'Kristen Protestan') as Resident['agama'],
    statusPerkawinan: (clampStr(r.statusPerkawinan, 50, 'Belum Menikah') || 'Belum Menikah') as Resident['statusPerkawinan'],
    tanggalPerkawinan: clampStr(r.tanggalPerkawinan, 32),
    kewarganegaraan: safeWarga,
    namaAyah: clampStr(r.namaAyah, 200, '-'),
    namaIbu: clampStr(r.namaIbu, 200, '-'),
    pendidikan: (clampStr(r.pendidikan, 50, 'SMA/SMK') || 'SMA/SMK') as Resident['pendidikan'],
    pekerjaan: clampStr(r.pekerjaan, 100, 'Lainnya'),
    hubunganKk: (clampStr(r.hubunganKk, 50, 'Kepala Keluarga') || 'Kepala Keluarga') as Resident['hubunganKk'],
    alamat: clampStr(r.alamat, 500, 'Desa Waihatu'),
    dusun: clampStr(r.dusun, 100, 'Dusun Waihatu') || 'Dusun Waihatu',
    rt: clampStr(r.rt, 16, '001'),
    rw: clampStr(r.rw, 16, '001'),
    statusPenduduk: (clampStr(r.statusPenduduk, 50, 'Tetap') || 'Tetap') as Resident['statusPenduduk'],
    noHp: clampStr(r.noHp, 32, '-'),
    createdAt: clampStr(r.createdAt, 64, now) || now,
    updatedAt: clampStr(r.updatedAt, 64, now) || now,
  };

  if (r.foto && typeof r.foto === 'string' && r.foto.length <= 500000) {
    clean.foto = r.foto;
  }

  return clean;
}

function sanitizeProfile(p: VillageProfile): VillageProfile {
  return {
    namaDesa: clampStr(p.namaDesa, 100, DEFAULT_VILLAGE_PROFILE.namaDesa) || DEFAULT_VILLAGE_PROFILE.namaDesa,
    kecamatan: clampStr(p.kecamatan, 100, DEFAULT_VILLAGE_PROFILE.kecamatan),
    kabupaten: clampStr(p.kabupaten, 100, DEFAULT_VILLAGE_PROFILE.kabupaten),
    provinsi: clampStr(p.provinsi, 100, DEFAULT_VILLAGE_PROFILE.provinsi),
    kodePos: clampStr(p.kodePos, 20, DEFAULT_VILLAGE_PROFILE.kodePos),
    alamatKantor: clampStr(p.alamatKantor, 500, DEFAULT_VILLAGE_PROFILE.alamatKantor),
    emailDesa: clampStr(p.emailDesa, 150, DEFAULT_VILLAGE_PROFILE.emailDesa),
    teleponDesa: clampStr(p.teleponDesa, 50, DEFAULT_VILLAGE_PROFILE.teleponDesa),
    namaKepalaDesa: clampStr(p.namaKepalaDesa, 150, DEFAULT_VILLAGE_PROFILE.namaKepalaDesa),
    nipKepalaDesa: clampStr(p.nipKepalaDesa, 50, DEFAULT_VILLAGE_PROFILE.nipKepalaDesa),
    tahunPendataan: Number.isFinite(Number(p.tahunPendataan)) ? Number(p.tahunPendataan) : 2026,
    logoUrl: clampStr(p.logoUrl && p.logoUrl.trim() !== '' ? p.logoUrl : DEFAULT_LOGO_DESA_SVG, 900000),
    logoKabupatenUrl: clampStr(
      p.logoKabupatenUrl && p.logoKabupatenUrl.trim() !== '' ? p.logoKabupatenUrl : DEFAULT_LOGO_KABUPATEN_SVG,
      900000
    ),
  };
}

function sanitizeBackup(b: BackupSnapshot): BackupSnapshot {
  const safeType = b.type === 'manual' || b.type === 'pre-import' ? b.type : 'auto';
  const cleanResidents = Array.isArray(b.residentsData)
    ? b.residentsData.slice(0, 2000).map(sanitizeResident)
    : [];

  const clean: BackupSnapshot = {
    id: sanitizeId(b.id, 'bk'),
    timestamp: clampStr(b.timestamp, 64, new Date().toISOString()),
    label: clampStr(b.label, 250, 'Backup Snapshot'),
    count: Number.isFinite(Number(b.count)) ? Number(b.count) : cleanResidents.length,
    sizeKb: Number.isFinite(Number(b.sizeKb)) ? Number(b.sizeKb) : 0,
    type: safeType,
    residentsData: cleanResidents,
  };

  if (b.profileData) {
    const sp = sanitizeProfile(b.profileData);
    clean.profileData = {
      ...sp,
      logoUrl: sp.logoUrl && sp.logoUrl.length > 50000 ? '' : sp.logoUrl,
      logoKabupatenUrl: sp.logoKabupatenUrl && sp.logoKabupatenUrl.length > 50000 ? '' : sp.logoKabupatenUrl,
    };
  }

  return clean;
}

function isPermissionDeniedError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return msg.includes('missing or insufficient permissions') || msg.includes('permission-denied');
}

function captureFirestoreError(error: unknown, operationType: OperationType, path: string | null): string {
  try {
    handleFirestoreError(error, operationType, path);
  } catch (wrapped) {
    return wrapped instanceof Error ? wrapped.message : String(wrapped);
  }
}

type BatchOp = { type: 'set'; path: [string, string]; data: Record<string, unknown> } | { type: 'delete'; path: [string, string] };

async function commitBatchedOperations(ops: BatchOp[]) {
  const CHUNK_SIZE = 400;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const chunk = ops.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const op of chunk) {
      const ref = doc(db, op.path[0], op.path[1]);
      if (op.type === 'set') {
        batch.set(ref, op.data);
      } else {
        batch.delete(ref);
      }
    }
    await batch.commit();
  }
}

const ResidentContext = createContext<ResidentContextType | undefined>(undefined);

export function ResidentProvider({ children }: { children: React.ReactNode }) {
  const [residents, setResidents] = useState<Resident[]>([]);
  const [villageProfile, setVillageProfile] = useState<VillageProfile>(DEFAULT_VILLAGE_PROFILE);
  const [autoBackupConfig, setAutoBackupConfig] = useState<AutoBackupConfig>(DEFAULT_AUTOBACKUP_CONFIG);
  const [backupsList, setBackupsList] = useState<BackupSnapshot[]>([]);

  // Cloud Firestore Sync status
  const [isCloudSynced, setIsCloudSynced] = useState<boolean>(false);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [cloudStatusText, setCloudStatusText] = useState<string>('Menghubungkan ke Firebase Firestore...');
  const [lastCloudSyncAt, setLastCloudSyncAt] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  // Admin Auth State
  const [adminCredentials, setAdminCredentials] = useState<AdminCredentials>(DEFAULT_ADMIN_CREDENTIALS);
  const [isAdminLoggedIn, setIsAdminLoggedIn] = useState<boolean>(false);

  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);

  const [activeTab, setActiveTab] = useState<string>('dashboard');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedDusunFilter, setSelectedDusunFilter] = useState<string>('Semua');

  const seedingInProgressRef = useRef<boolean>(false);

  // Hydrate client local session & cached backups after mount to avoid SSR hydration mismatch
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const storedSession = localStorage.getItem(STORAGE_KEY_ADMIN_SESSION);
        if (storedSession === 'true') {
          setIsAdminLoggedIn(true);
        }
        const storedBackups = localStorage.getItem(STORAGE_KEY_BACKUPS);
        if (storedBackups) {
          setBackupsList(JSON.parse(storedBackups));
        }
      } catch (e) {
        console.error('LocalStorage load error:', e);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  // Helper: persist backup snapshot to Firestore & localStorage
  const persistBackupToFirestore = useCallback(async (snapshot: BackupSnapshot) => {
    const cleanSnap = sanitizeBackup(snapshot);
    const payloadBytes = new Blob([JSON.stringify(cleanSnap)]).size;
    if (payloadBytes > 850000) {
      // If payload with full array exceeds safe Firestore 1MB doc limit, store metadata-only array in Firestore
      const compactSnap: BackupSnapshot = {
        ...cleanSnap,
        residentsData: [],
        label: `${cleanSnap.label} (Data penuh tersimpan lokal)`,
      };
      try {
        await setDoc(doc(db, 'backups', compactSnap.id), compactSnap);
      } catch (err) {
        if (isPermissionDeniedError(err)) {
          setSyncError(captureFirestoreError(err, OperationType.WRITE, `backups/${compactSnap.id}`));
        }
        console.error('Firestore compact backup save error:', err);
      }
      return;
    }

    try {
      await setDoc(doc(db, 'backups', cleanSnap.id), cleanSnap);
      setLastCloudSyncAt(new Date().toISOString());
    } catch (err) {
      if (isPermissionDeniedError(err)) {
        setSyncError(captureFirestoreError(err, OperationType.WRITE, `backups/${cleanSnap.id}`));
      }
      console.error('Firestore backup save error:', err);
    }
  }, []);

  // REALTIME FIRESTORE SUBSCRIPTIONS & INITIAL BOOT SYNC
  useEffect(() => {
    let isMounted = true;

    testConnection().then((res) => {
      if (!isMounted) return;
      if (!res.ok) {
        setSyncError(res.errorMessage || 'Koneksi ke Firebase gagal.');
      }
    });

    // 1. Subscribe to Residents collection
    const residentsCol = collection(db, 'residents');
    const unsubResidents = onSnapshot(
      residentsCol,
      async (snapshot) => {
        if (!isMounted) return;
        setIsCloudSynced(true);
        setSyncError(null);
        setCloudStatusText('Tersinkron ke Firebase Firestore (Real-Time)');
        setLastCloudSyncAt(new Date().toISOString());

        if (snapshot.empty && !snapshot.metadata.fromCache && !seedingInProgressRef.current) {
          seedingInProgressRef.current = true;
          try {
            const initSnap = await getDoc(doc(db, 'system_config', 'init'));
            if (!initSnap.exists()) {
              // First-ever Firebase boot: migrate localStorage residents if present, otherwise seed INITIAL_RESIDENTS
              let seedList: Resident[] = INITIAL_RESIDENTS;
              try {
                const localRaw = localStorage.getItem(STORAGE_KEY_RESIDENTS);
                if (localRaw) {
                  const parsedLocal = JSON.parse(localRaw);
                  if (Array.isArray(parsedLocal) && parsedLocal.length > 0) {
                    seedList = parsedLocal;
                  }
                }
              } catch {
                // fallback to INITIAL_RESIDENTS
              }

              const sanitizedSeed = seedList.map(sanitizeResident);
              const ops: BatchOp[] = sanitizedSeed.map((r) => ({
                type: 'set',
                path: ['residents', r.id],
                data: r as unknown as Record<string, unknown>,
              }));
              ops.push({
                type: 'set',
                path: ['system_config', 'init'],
                data: { seeded: true, seededAt: new Date().toISOString() },
              });
              await commitBatchedOperations(ops);
              if (isMounted) {
                setResidents(sanitizedSeed);
              }
            } else if (isMounted) {
              setResidents([]);
            }
          } catch (err) {
            if (isPermissionDeniedError(err)) {
              setSyncError(captureFirestoreError(err, OperationType.WRITE, 'residents'));
            }
            console.error('Error seeding residents to Firestore:', err);
          } finally {
            seedingInProgressRef.current = false;
          }
        } else {
          const loaded: Resident[] = [];
          snapshot.forEach((docSnap) => {
            loaded.push(docSnap.data() as Resident);
          });
          loaded.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
          setResidents(loaded);
          try {
            localStorage.setItem(STORAGE_KEY_RESIDENTS, JSON.stringify(loaded));
          } catch (e) {
            console.error(e);
          }
        }
      },
      (error) => {
        if (!isMounted) return;
        const errInfo = buildFirestoreErrorInfo(error, OperationType.LIST, 'residents');
        console.error('Firestore residents snapshot error:', JSON.stringify(errInfo));
        setIsCloudSynced(false);
        setSyncError(errInfo.error);
        setCloudStatusText('Mode Offline / Menggunakan Cache Lokal');

        try {
          const cached = localStorage.getItem(STORAGE_KEY_RESIDENTS);
          if (cached) {
            setResidents(JSON.parse(cached));
          } else {
            setResidents(INITIAL_RESIDENTS);
          }
        } catch {
          setResidents(INITIAL_RESIDENTS);
        }
      }
    );

    // 2. Subscribe to Village Profile
    const profileRef = doc(db, 'village_profile', 'profile');
    const unsubProfile = onSnapshot(
      profileRef,
      (docSnap) => {
        if (!isMounted) return;
        if (docSnap.exists()) {
          const parsed = docSnap.data() as VillageProfile;
          const merged = sanitizeProfile({ ...DEFAULT_VILLAGE_PROFILE, ...parsed });
          setVillageProfile(merged);
          try {
            localStorage.setItem(STORAGE_KEY_PROFILE, JSON.stringify(merged));
          } catch {
            // ignore
          }
        } else if (!docSnap.metadata.fromCache) {
          let initialProfile = DEFAULT_VILLAGE_PROFILE;
          try {
            const localProf = localStorage.getItem(STORAGE_KEY_PROFILE);
            if (localProf) {
              initialProfile = sanitizeProfile({ ...DEFAULT_VILLAGE_PROFILE, ...JSON.parse(localProf) });
            }
          } catch {
            // fallback
          }
          setDoc(profileRef, initialProfile).catch((err) => {
            console.error('Profile seed error:', buildFirestoreErrorInfo(err, OperationType.WRITE, 'village_profile/profile'));
          });
        }
      },
      (error) => {
        console.error('Firestore profile snapshot error:', buildFirestoreErrorInfo(error, OperationType.GET, 'village_profile/profile'));
      }
    );

    // 3. Subscribe to Admin Credentials
    const credsRef = doc(db, 'admin_config', 'credentials');
    const unsubCreds = onSnapshot(
      credsRef,
      (docSnap) => {
        if (!isMounted) return;
        if (docSnap.exists()) {
          const data = docSnap.data() as AdminCredentials;
          setAdminCredentials(data);
          try {
            localStorage.setItem(STORAGE_KEY_ADMIN_CREDS, JSON.stringify(data));
          } catch {
            // ignore
          }
        } else if (!docSnap.metadata.fromCache) {
          let initialCreds = DEFAULT_ADMIN_CREDENTIALS;
          try {
            const localCreds = localStorage.getItem(STORAGE_KEY_ADMIN_CREDS);
            if (localCreds) {
              initialCreds = JSON.parse(localCreds);
            }
          } catch {
            // fallback
          }
          setDoc(credsRef, initialCreds).catch((err) => {
            console.error('Creds seed error:', buildFirestoreErrorInfo(err, OperationType.WRITE, 'admin_config/credentials'));
          });
        }
      },
      (error) => {
        console.error('Firestore creds snapshot error:', buildFirestoreErrorInfo(error, OperationType.GET, 'admin_config/credentials'));
      }
    );

    // 4. Subscribe to Cloud Backups collection
    const backupsCol = collection(db, 'backups');
    const unsubBackups = onSnapshot(
      backupsCol,
      (snapshot) => {
        if (!isMounted) return;
        if (!snapshot.empty) {
          const loadedBackups: BackupSnapshot[] = [];
          snapshot.forEach((docSnap) => {
            loadedBackups.push(docSnap.data() as BackupSnapshot);
          });
          loadedBackups.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
          const trimmed = loadedBackups.slice(0, 12);
          setBackupsList(trimmed);
          try {
            localStorage.setItem(STORAGE_KEY_BACKUPS, JSON.stringify(trimmed));
          } catch {
            // ignore
          }
        } else if (!snapshot.metadata.fromCache) {
          // Migrate any existing localStorage backups to Firestore once
          try {
            const localBk = localStorage.getItem(STORAGE_KEY_BACKUPS);
            if (localBk) {
              const parsedBk: BackupSnapshot[] = JSON.parse(localBk);
              if (Array.isArray(parsedBk) && parsedBk.length > 0) {
                parsedBk.slice(0, 12).forEach((b) => {
                  persistBackupToFirestore(b);
                });
              }
            }
          } catch {
            // ignore
          }
        }
      },
      (error) => {
        console.error('Firestore backups snapshot error:', buildFirestoreErrorInfo(error, OperationType.LIST, 'backups'));
      }
    );

    // 5. Subscribe to AutoBackup Config
    const autoBackupRef = doc(db, 'system_config', 'autobackup');
    const unsubAutoBackup = onSnapshot(
      autoBackupRef,
      (docSnap) => {
        if (!isMounted) return;
        if (docSnap.exists()) {
          const cfg = docSnap.data() as AutoBackupConfig;
          setAutoBackupConfig({ ...DEFAULT_AUTOBACKUP_CONFIG, ...cfg });
          try {
            localStorage.setItem(STORAGE_KEY_AUTOBACKUP_CONFIG, JSON.stringify(cfg));
          } catch {
            // ignore
          }
        } else if (!docSnap.metadata.fromCache) {
          let initialCfg = DEFAULT_AUTOBACKUP_CONFIG;
          try {
            const localCfg = localStorage.getItem(STORAGE_KEY_AUTOBACKUP_CONFIG);
            if (localCfg) {
              initialCfg = { ...DEFAULT_AUTOBACKUP_CONFIG, ...JSON.parse(localCfg) };
            }
          } catch {
            // fallback
          }
          setDoc(autoBackupRef, {
            enabled: Boolean(initialCfg.enabled),
            frequency: initialCfg.frequency || 'realtime',
            autoDownloadExcel: Boolean(initialCfg.autoDownloadExcel),
            cloudSyncEnabled: Boolean(initialCfg.cloudSyncEnabled),
            lastBackupTime: initialCfg.lastBackupTime || new Date().toISOString(),
          }).catch((err) => {
            console.error('AutoBackup seed error:', buildFirestoreErrorInfo(err, OperationType.WRITE, 'system_config/autobackup'));
          });
        }
      },
      (error) => {
        console.error('Firestore autobackup snapshot error:', buildFirestoreErrorInfo(error, OperationType.GET, 'system_config/autobackup'));
      }
    );

    return () => {
      isMounted = false;
      unsubResidents();
      unsubProfile();
      unsubCreds();
      unsubBackups();
      unsubAutoBackup();
    };
  }, [persistBackupToFirestore]);

  // Helper to persist backup snapshots locally + in Firestore
  const saveBackups = (newList: BackupSnapshot[]) => {
    const trimmed = newList.slice(0, 12);
    setBackupsList(trimmed);
    try {
      localStorage.setItem(STORAGE_KEY_BACKUPS, JSON.stringify(trimmed));
    } catch (err) {
      console.error('Failed to save backups locally:', err);
    }
  };

  // Internal auto backup snapshot generator
  const triggerAutoBackupSnapshot = (
    currentResidents: Resident[],
    customType: 'auto' | 'pre-import' = 'auto',
    customLabel?: string
  ) => {
    if (!autoBackupConfig.enabled && customType === 'auto') return;

    const now = new Date();
    const formattedTime = now.toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    const newSnapshot: BackupSnapshot = sanitizeBackup({
      id: 'bk-' + Date.now(),
      timestamp: now.toISOString(),
      label: customLabel || `Otomatis: Perubahan Database (${currentResidents.length} Warga - ${formattedTime})`,
      count: currentResidents.length,
      sizeKb: Math.round((JSON.stringify(currentResidents).length / 1024) * 10) / 10,
      type: customType,
      residentsData: currentResidents,
      profileData: villageProfile,
    });

    const updatedList = [newSnapshot, ...backupsList];
    saveBackups(updatedList);
    persistBackupToFirestore(newSnapshot);

    // Clean up older snapshots beyond 12 from Firestore
    if (updatedList.length > 12) {
      updatedList.slice(12).forEach((oldSnap) => {
        deleteDoc(doc(db, 'backups', oldSnap.id)).catch(() => {});
      });
    }

    const nowIso = now.toISOString();
    const newConfig: AutoBackupConfig = { ...autoBackupConfig, lastBackupTime: nowIso };
    setAutoBackupConfig(newConfig);
    setDoc(
      doc(db, 'system_config', 'autobackup'),
      {
        enabled: Boolean(newConfig.enabled),
        frequency: newConfig.frequency || 'realtime',
        autoDownloadExcel: Boolean(newConfig.autoDownloadExcel),
        cloudSyncEnabled: Boolean(newConfig.cloudSyncEnabled),
        lastBackupTime: nowIso,
      },
      { merge: true }
    ).catch((err) => {
      if (isPermissionDeniedError(err)) {
        setSyncError(captureFirestoreError(err, OperationType.WRITE, 'system_config/autobackup'));
      }
      console.error('Firestore autobackup update error:', err);
    });

    if (autoBackupConfig.autoDownloadExcel) {
      exportResidentsToExcel(currentResidents, villageProfile.namaDesa);
    }
  };

  const updateAutoBackupConfig = (config: Partial<AutoBackupConfig>) => {
    const updated = { ...autoBackupConfig, ...config };
    setAutoBackupConfig(updated);
    try {
      localStorage.setItem(STORAGE_KEY_AUTOBACKUP_CONFIG, JSON.stringify(updated));
    } catch {
      // ignore
    }
    setDoc(
      doc(db, 'system_config', 'autobackup'),
      {
        enabled: Boolean(updated.enabled),
        frequency: updated.frequency || 'realtime',
        autoDownloadExcel: Boolean(updated.autoDownloadExcel),
        cloudSyncEnabled: Boolean(updated.cloudSyncEnabled),
        lastBackupTime: updated.lastBackupTime || new Date().toISOString(),
      },
      { merge: true }
    ).catch((err) => {
      if (isPermissionDeniedError(err)) {
        setSyncError(captureFirestoreError(err, OperationType.WRITE, 'system_config/autobackup'));
      }
      console.error('Failed to sync autoBackupConfig:', err);
    });
  };

  const createManualBackup = (label?: string): BackupSnapshot => {
    const now = new Date();
    const formattedTime = now.toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    const newSnapshot: BackupSnapshot = sanitizeBackup({
      id: 'bk-' + Date.now(),
      timestamp: now.toISOString(),
      label: label || `Backup Manual Admin (${residents.length} Warga - ${formattedTime})`,
      count: residents.length,
      sizeKb: Math.round((JSON.stringify(residents).length / 1024) * 10) / 10,
      type: 'manual',
      residentsData: [...residents],
      profileData: villageProfile,
    });

    const updatedList = [newSnapshot, ...backupsList];
    saveBackups(updatedList);
    persistBackupToFirestore(newSnapshot);
    updateAutoBackupConfig({ lastBackupTime: now.toISOString() });
    return newSnapshot;
  };

  const restoreBackup = (backupId: string): boolean => {
    const target = backupsList.find((b) => b.id === backupId);
    if (!target || !target.residentsData || target.residentsData.length === 0) return false;

    triggerAutoBackupSnapshot(
      residents,
      'pre-import',
      `Cadangan Otomatis Sebelum Restore (${new Date().toLocaleTimeString('id-ID')})`
    );

    const ops: BatchOp[] = [];
    // Remove residents not in target snapshot so restore is exact
    const targetIds = new Set(target.residentsData.map((r) => sanitizeId(r.id, 'res')));
    residents.forEach((r) => {
      const safeId = sanitizeId(r.id, 'res');
      if (!targetIds.has(safeId)) {
        ops.push({ type: 'delete', path: ['residents', safeId] });
      }
    });
    target.residentsData.forEach((r) => {
      const clean = sanitizeResident(r);
      ops.push({
        type: 'set',
        path: ['residents', clean.id],
        data: clean as unknown as Record<string, unknown>,
      });
    });

    commitBatchedOperations(ops)
      .then(() => setLastCloudSyncAt(new Date().toISOString()))
      .catch((err) => {
        if (isPermissionDeniedError(err)) {
          setSyncError(captureFirestoreError(err, OperationType.WRITE, 'residents'));
        }
        console.error('Firestore restore error:', err);
      });

    if (target.profileData) {
      updateVillageProfile({
        ...target.profileData,
        logoUrl: target.profileData.logoUrl || villageProfile.logoUrl,
        logoKabupatenUrl: target.profileData.logoKabupatenUrl || villageProfile.logoKabupatenUrl,
      });
    }
    return true;
  };

  const deleteBackup = (backupId: string) => {
    const updated = backupsList.filter((b) => b.id !== backupId);
    saveBackups(updated);
    deleteDoc(doc(db, 'backups', backupId)).catch((err) => {
      if (isPermissionDeniedError(err)) {
        setSyncError(captureFirestoreError(err, OperationType.DELETE, `backups/${backupId}`));
      }
      console.error('Firestore delete backup error:', err);
    });
  };

  const triggerExcelBackupNow = (): boolean => {
    const success = exportResidentsToExcel(residents, villageProfile.namaDesa);
    if (success) {
      createManualBackup(`Export Excel Manual (${residents.length} Warga)`);
    }
    return success;
  };

  const exportCloudBackupJson = () => {
    const backupPackage = {
      appName: 'SIPENDUK Desa Waihatu',
      exportedAt: new Date().toISOString(),
      villageProfile,
      residentsCount: residents.length,
      residents,
      backupsList,
    };

    const jsonStr = JSON.stringify(backupPackage, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `SIPENDUK_Cloud_Backup_Desa_${villageProfile.namaDesa}_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const importCloudBackupJson = (jsonString: string): boolean => {
    try {
      const parsed = JSON.parse(jsonString);
      if (parsed.residents && Array.isArray(parsed.residents)) {
        createManualBackup('Cadangan Sebelum Impor File JSON Cloud');

        const ops: BatchOp[] = [];
        const importedClean = parsed.residents.map(sanitizeResident);
        const importedIds = new Set(importedClean.map((r: Resident) => r.id));

        residents.forEach((r) => {
          if (!importedIds.has(r.id)) {
            ops.push({ type: 'delete', path: ['residents', r.id] });
          }
        });
        importedClean.forEach((r: Resident) => {
          ops.push({
            type: 'set',
            path: ['residents', r.id],
            data: r as unknown as Record<string, unknown>,
          });
        });

        commitBatchedOperations(ops)
          .then(() => setLastCloudSyncAt(new Date().toISOString()))
          .catch((err) => {
            if (isPermissionDeniedError(err)) {
              setSyncError(captureFirestoreError(err, OperationType.WRITE, 'residents'));
            }
            console.error('Import cloud JSON error:', err);
          });

        if (parsed.villageProfile) {
          updateVillageProfile({ ...DEFAULT_VILLAGE_PROFILE, ...parsed.villageProfile });
        }
        return true;
      }
      return false;
    } catch (e) {
      console.error('Invalid JSON backup file:', e);
      return false;
    }
  };

  // Explicit full push / synchronization to Firebase Firestore
  const syncAllToFirebase = useCallback(async (): Promise<SyncResult> => {
    setIsSyncing(true);
    setSyncError(null);
    try {
      const conn = await testConnection();
      if (!conn.ok) {
        setIsCloudSynced(false);
        setSyncError(conn.errorMessage || 'Perangkat sedang offline atau konfigurasi Firebase gagal.');
        setCloudStatusText('Gagal Menghubungi Firebase');
        return {
          success: false,
          message: `Gagal terhubung ke Firebase: ${conn.errorMessage || 'Periksa koneksi internet Anda.'}`,
          residentsCount: residents.length,
          backupsCount: backupsList.length,
        };
      }

      const ops: BatchOp[] = [];
      const cleanResidents = residents.map(sanitizeResident);
      cleanResidents.forEach((r) => {
        ops.push({
          type: 'set',
          path: ['residents', r.id],
          data: r as unknown as Record<string, unknown>,
        });
      });

      const cleanProfile = sanitizeProfile(villageProfile);
      const profileBytes = new Blob([JSON.stringify(cleanProfile)]).size;
      if (profileBytes > 950000) {
        return {
          success: false,
          message: 'Ukuran gabungan kedua logo desa melebihi batas dokumen Firestore (1 MB). Silakan gunakan gambar logo yang lebih kecil.',
          residentsCount: residents.length,
          backupsCount: backupsList.length,
        };
      }

      ops.push({
        type: 'set',
        path: ['village_profile', 'profile'],
        data: cleanProfile as unknown as Record<string, unknown>,
      });

      ops.push({
        type: 'set',
        path: ['admin_config', 'credentials'],
        data: {
          username: clampStr(adminCredentials.username, 64, 'admin') || 'admin',
          password: clampStr(adminCredentials.password, 128, 'admin') || 'admin',
        },
      });

      ops.push({
        type: 'set',
        path: ['system_config', 'autobackup'],
        data: {
          enabled: Boolean(autoBackupConfig.enabled),
          frequency: autoBackupConfig.frequency || 'realtime',
          autoDownloadExcel: Boolean(autoBackupConfig.autoDownloadExcel),
          cloudSyncEnabled: Boolean(autoBackupConfig.cloudSyncEnabled),
          lastBackupTime: autoBackupConfig.lastBackupTime || new Date().toISOString(),
        },
      });

      ops.push({
        type: 'set',
        path: ['system_config', 'init'],
        data: { seeded: true, seededAt: new Date().toISOString() },
      });

      await commitBatchedOperations(ops);

      // Sync backups safely (check size for each)
      for (const bk of backupsList.slice(0, 12)) {
        await persistBackupToFirestore(bk);
      }

      const nowIso = new Date().toISOString();
      setIsCloudSynced(true);
      setLastCloudSyncAt(nowIso);
      setCloudStatusText('Tersinkron ke Firebase Firestore (Real-Time)');

      return {
        success: true,
        message: `Sinkronisasi ke Firebase berhasil! ${cleanResidents.length} data warga, profil desa, akun admin, dan ${Math.min(backupsList.length, 12)} snapshot cadangan telah disatukan di Cloud Firestore.`,
        residentsCount: cleanResidents.length,
        backupsCount: Math.min(backupsList.length, 12),
      };
    } catch (err) {
      const msg = isPermissionDeniedError(err)
        ? captureFirestoreError(err, OperationType.WRITE, 'syncAllToFirebase')
        : err instanceof Error
        ? err.message
        : String(err);
      setSyncError(msg);
      return {
        success: false,
        message: `Sinkronisasi Firebase mengalami kendala: ${msg}`,
        residentsCount: residents.length,
        backupsCount: backupsList.length,
      };
    } finally {
      setIsSyncing(false);
    }
  }, [residents, villageProfile, adminCredentials, autoBackupConfig, backupsList, persistBackupToFirestore]);

  // Admin Auth Handlers
  const loginAdmin = (username: string, password: string): boolean => {
    if (
      username.trim().toLowerCase() === adminCredentials.username.trim().toLowerCase() &&
      password === adminCredentials.password
    ) {
      setIsAdminLoggedIn(true);
      try {
        localStorage.setItem(STORAGE_KEY_ADMIN_SESSION, 'true');
      } catch (e) {
        console.error(e);
      }
      setIsAuthModalOpen(false);
      if (pendingAction) {
        pendingAction();
        setPendingAction(null);
      }
      return true;
    }
    return false;
  };

  const logoutAdmin = () => {
    setIsAdminLoggedIn(false);
    try {
      localStorage.removeItem(STORAGE_KEY_ADMIN_SESSION);
    } catch (e) {
      console.error(e);
    }
  };

  const updateAdminCredentials = (creds: Partial<AdminCredentials>) => {
    const updated: AdminCredentials = {
      username: clampStr(creds.username ?? adminCredentials.username, 64, 'admin') || 'admin',
      password: clampStr(creds.password ?? adminCredentials.password, 128, 'admin') || 'admin',
    };
    setAdminCredentials(updated);
    try {
      localStorage.setItem(STORAGE_KEY_ADMIN_CREDS, JSON.stringify(updated));
    } catch {
      // ignore
    }

    const credsRef = doc(db, 'admin_config', 'credentials');
    setDoc(credsRef, updated, { merge: true })
      .then(() => setLastCloudSyncAt(new Date().toISOString()))
      .catch((e) => {
        if (isPermissionDeniedError(e)) {
          setSyncError(captureFirestoreError(e, OperationType.WRITE, 'admin_config/credentials'));
        }
        console.error('Firestore update admin credentials error:', e);
      });
  };

  const requireAdmin = (actionCallback: () => void) => {
    if (isAdminLoggedIn) {
      actionCallback();
    } else {
      setPendingAction(() => actionCallback);
      setIsAuthModalOpen(true);
    }
  };

  // CRUD ACTIONS WRITING DIRECTLY TO FIRESTORE
  const addResident = (data: Omit<Resident, 'id' | 'createdAt' | 'updatedAt'>): Resident => {
    const newId = 'res-' + Date.now();
    const now = new Date().toISOString();
    const newResident = sanitizeResident({
      ...data,
      id: newId,
      createdAt: now,
      updatedAt: now,
    });

    const docRef = doc(db, 'residents', newId);
    setDoc(docRef, newResident)
      .then(() => setLastCloudSyncAt(new Date().toISOString()))
      .catch((e) => {
        if (isPermissionDeniedError(e)) {
          setSyncError(captureFirestoreError(e, OperationType.CREATE, `residents/${newId}`));
        }
        console.error('Firestore add error:', e);
      });

    triggerAutoBackupSnapshot([newResident, ...residents]);
    return newResident;
  };

  const updateResident = (id: string, data: Partial<Resident>) => {
    const existingRes = residents.find((r) => r.id === id);
    const now = new Date().toISOString();
    const merged = sanitizeResident({
      ...(existingRes || ({ id } as Resident)),
      ...data,
      id,
      updatedAt: now,
    });

    const docRef = doc(db, 'residents', id);
    setDoc(docRef, merged)
      .then(() => setLastCloudSyncAt(new Date().toISOString()))
      .catch((e) => {
        if (isPermissionDeniedError(e)) {
          setSyncError(captureFirestoreError(e, OperationType.UPDATE, `residents/${id}`));
        }
        console.error('Firestore update error:', e);
      });

    const updated = residents.map((r) => (r.id === id ? merged : r));
    triggerAutoBackupSnapshot(updated);
  };

  const deleteResident = (id: string) => {
    const docRef = doc(db, 'residents', id);
    deleteDoc(docRef)
      .then(() => setLastCloudSyncAt(new Date().toISOString()))
      .catch((e) => {
        if (isPermissionDeniedError(e)) {
          setSyncError(captureFirestoreError(e, OperationType.DELETE, `residents/${id}`));
        }
        console.error('Firestore delete error:', e);
      });

    const updated = residents.filter((r) => r.id !== id);
    triggerAutoBackupSnapshot(updated);
  };

  const importResidents = (imported: Resident[], mode: 'append' | 'overwrite') => {
    createManualBackup(`Cadangan Otomatis Sebelum Impor Excel (${mode.toUpperCase()})`);

    const ops: BatchOp[] = [];
    if (mode === 'overwrite') {
      const cleanImported = imported.map(sanitizeResident);
      const importedIds = new Set(cleanImported.map((r) => r.id));
      residents.forEach((r) => {
        if (!importedIds.has(r.id)) {
          ops.push({ type: 'delete', path: ['residents', r.id] });
        }
      });
      cleanImported.forEach((r) => {
        ops.push({
          type: 'set',
          path: ['residents', r.id],
          data: r as unknown as Record<string, unknown>,
        });
      });
    } else {
      const existingNiks = new Set(residents.map((r) => r.nik));
      const filteredNew = imported.filter((r) => !existingNiks.has(r.nik)).map(sanitizeResident);
      filteredNew.forEach((r) => {
        ops.push({
          type: 'set',
          path: ['residents', r.id],
          data: r as unknown as Record<string, unknown>,
        });
      });
    }

    commitBatchedOperations(ops)
      .then(() => setLastCloudSyncAt(new Date().toISOString()))
      .catch((e) => {
        if (isPermissionDeniedError(e)) {
          setSyncError(captureFirestoreError(e, OperationType.WRITE, 'residents'));
        }
        console.error('Firestore import batch error:', e);
      });
  };

  const updateVillageProfile = (data: Partial<VillageProfile>) => {
    const updated = sanitizeProfile({ ...villageProfile, ...data });
    const byteSize = new Blob([JSON.stringify(updated)]).size;
    if (byteSize > 950000) {
      setSyncError('Ukuran profil desa beserta logo melebihi batas 1 MB Firestore.');
      return;
    }
    setVillageProfile(updated);
    try {
      localStorage.setItem(STORAGE_KEY_PROFILE, JSON.stringify(updated));
    } catch {
      // ignore
    }
    const profileRef = doc(db, 'village_profile', 'profile');
    setDoc(profileRef, updated)
      .then(() => setLastCloudSyncAt(new Date().toISOString()))
      .catch((e) => {
        if (isPermissionDeniedError(e)) {
          setSyncError(captureFirestoreError(e, OperationType.WRITE, 'village_profile/profile'));
        }
        console.error('Firestore profile update error:', e);
      });
  };

  const resetDatabase = () => {
    createManualBackup('Cadangan Sebelum Reset Database');

    const ops: BatchOp[] = [];
    const seedIds = new Set(INITIAL_RESIDENTS.map((r) => r.id));
    residents.forEach((r) => {
      if (!seedIds.has(r.id)) {
        ops.push({ type: 'delete', path: ['residents', r.id] });
      }
    });
    INITIAL_RESIDENTS.forEach((r) => {
      const clean = sanitizeResident(r);
      ops.push({
        type: 'set',
        path: ['residents', clean.id],
        data: clean as unknown as Record<string, unknown>,
      });
    });

    commitBatchedOperations(ops)
      .then(() => setLastCloudSyncAt(new Date().toISOString()))
      .catch((e) => {
        if (isPermissionDeniedError(e)) {
          setSyncError(captureFirestoreError(e, OperationType.WRITE, 'residents'));
        }
        console.error('Firestore reset error:', e);
      });

    updateVillageProfile(DEFAULT_VILLAGE_PROFILE);
  };

  // Derived Kartu Keluarga List
  const kartuKeluargaList = useMemo(() => {
    const kkMap = new Map<string, Resident[]>();
    residents.forEach((r) => {
      const noKk = r.noKk || 'Lainnya';
      if (!kkMap.has(noKk)) {
        kkMap.set(noKk, []);
      }
      kkMap.get(noKk)!.push(r);
    });

    const result: KartuKeluargaData[] = [];
    kkMap.forEach((members, noKk) => {
      const kepala = members.find((m) => m.hubunganKk === 'Kepala Keluarga') || members[0];
      result.push({
        noKk,
        kepalaKeluarga: kepala ? kepala.nama : 'Belum Ditentukan',
        nikKepala: kepala ? kepala.nik : '-',
        alamat: kepala ? kepala.alamat : '-',
        dusun: kepala ? kepala.dusun : '-',
        rt: kepala ? kepala.rt : '-',
        rw: kepala ? kepala.rw : '-',
        anggota: members,
        jumlahAnggota: members.length,
      });
    });

    return result.sort((a, b) => a.noKk.localeCompare(b.noKk));
  }, [residents]);

  // Calculated Stats
  const stats = useMemo(() => {
    const totalPenduduk = residents.length;
    let lakiLaki = 0;
    let perempuan = 0;
    let balita = 0;
    let anak = 0;
    let remaja = 0;
    let dewasa = 0;
    let lansia = 0;

    const dusunMap = new Map<string, { total: number; laki: number; perempuan: number }>();
    const pendidikanMap = new Map<string, number>();
    const pekerjaanMap = new Map<string, number>();

    residents.forEach((r) => {
      if (r.jenisKelamin === 'Laki-laki') lakiLaki++;
      else if (r.jenisKelamin === 'Perempuan') perempuan++;

      const age = getAge(r.tanggalLahir);
      const kat = getKategoriUmur(age);
      if (kat === 'Balita') balita++;
      else if (kat === 'Anak') anak++;
      else if (kat === 'Remaja') remaja++;
      else if (kat === 'Dewasa') dewasa++;
      else if (kat === 'Lansia') lansia++;

      // Dusun stats
      const dName = r.dusun || 'Lainnya';
      if (!dusunMap.has(dName)) {
        dusunMap.set(dName, { total: 0, laki: 0, perempuan: 0 });
      }
      const dStats = dusunMap.get(dName)!;
      dStats.total += 1;
      if (r.jenisKelamin === 'Laki-laki') dStats.laki += 1;
      else dStats.perempuan += 1;

      // Pendidikan
      const edu = r.pendidikan || 'Tidak/Belum Sekolah';
      pendidikanMap.set(edu, (pendidikanMap.get(edu) || 0) + 1);

      // Pekerjaan
      const job = r.pekerjaan || 'Lainnya';
      pekerjaanMap.set(job, (pekerjaanMap.get(job) || 0) + 1);
    });

    const dusunStats = Array.from(dusunMap.entries()).map(([name, data]) => ({
      name,
      ...data,
    }));

    const pendidikanStats = Array.from(pendidikanMap.entries()).map(([name, count]) => ({
      name,
      count,
    }));

    const pekerjaanStats = Array.from(pekerjaanMap.entries()).map(([name, count]) => ({
      name,
      count,
    }));

    return {
      totalPenduduk,
      lakiLaki,
      perempuan,
      jumlahKk: kartuKeluargaList.length,
      balita,
      anak,
      remaja,
      dewasa,
      lansia,
      dusunStats,
      pendidikanStats,
      pekerjaanStats,
    };
  }, [residents, kartuKeluargaList]);

  return (
    <ResidentContext.Provider
      value={{
        residents,
        villageProfile,
        activeTab,
        setActiveTab,
        searchQuery,
        setSearchQuery,
        selectedDusunFilter,
        setSelectedDusunFilter,
        isCloudSynced,
        isSyncing,
        cloudStatusText,
        lastCloudSyncAt,
        syncError,
        syncAllToFirebase,
        addResident,
        updateResident,
        deleteResident,
        importResidents,
        updateVillageProfile,
        resetDatabase,
        autoBackupConfig,
        updateAutoBackupConfig,
        backupsList,
        createManualBackup,
        restoreBackup,
        deleteBackup,
        triggerExcelBackupNow,
        exportCloudBackupJson,
        importCloudBackupJson,
        adminCredentials,
        isAdminLoggedIn,
        isAuthModalOpen,
        setIsAuthModalOpen,
        loginAdmin,
        logoutAdmin,
        updateAdminCredentials,
        requireAdmin,
        kartuKeluargaList,
        stats,
      }}
    >
      {children}
    </ResidentContext.Provider>
  );
}

export function useResidents() {
  const context = useContext(ResidentContext);
  if (!context) {
    throw new Error('useResidents must be used within a ResidentProvider');
  }
  return context;
}
