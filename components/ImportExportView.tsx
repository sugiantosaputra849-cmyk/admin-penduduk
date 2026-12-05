'use client';

import React, { useState } from 'react';
import { useResidents } from '@/context/ResidentContext';
import { Resident, BackupSnapshot } from '@/types/resident';
import { exportResidentsToExcel } from '@/lib/excel-helper';
import { firebaseMetadata } from '@/lib/firebase';
import { 
  ArrowUpDown, 
  FileSpreadsheet, 
  Upload, 
  Download, 
  Database, 
  RefreshCw, 
  CheckCircle, 
  AlertTriangle,
  FileText,
  FileCheck,
  Clock,
  Cloud,
  History,
  RotateCcw,
  Trash2,
  Save
} from 'lucide-react';
import * as XLSX from 'xlsx';

export function ImportExportView() {
  const { 
    residents, 
    importResidents, 
    villageProfile,
    autoBackupConfig,
    updateAutoBackupConfig,
    backupsList,
    createManualBackup,
    restoreBackup,
    deleteBackup,
    triggerExcelBackupNow,
    exportCloudBackupJson,
    importCloudBackupJson,
    requireAdmin,
    isCloudSynced,
    isSyncing,
    cloudStatusText,
    lastCloudSyncAt,
    syncError,
    syncAllToFirebase
  } = useResidents();

  const [importStatus, setImportStatus] = useState<{
    type: 'success' | 'error' | 'info' | null;
    message: string;
  }>({ type: null, message: '' });

  const [importMode, setImportMode] = useState<'append' | 'overwrite'>('append');
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [deletingSnapshotId, setDeletingSnapshotId] = useState<string | null>(null);
  const [confirmRestoreSnapshot, setConfirmRestoreSnapshot] = useState<BackupSnapshot | null>(null);

  const handleSyncToFirebaseNow = () => {
    requireAdmin(async () => {
      const result = await syncAllToFirebase();
      setImportStatus({
        type: result.success ? 'success' : 'error',
        message: result.message
      });
    });
  };

  // Trigger Excel Download and Record Backup Snapshot
  const handleExportAllToExcel = () => {
    if (!residents || residents.length === 0) {
      setImportStatus({
        type: 'error',
        message: 'Tidak ada data penduduk di dalam database untuk diekspor.'
      });
      return;
    }

    const success = triggerExcelBackupNow();
    if (success) {
      setImportStatus({
        type: 'success',
        message: `Berhasil mengunduh seluruh database (${residents.length} data penduduk) ke file Excel (.xlsx). Snapshot backup otomatis telah disinkronkan ke Firebase.`
      });
    }
  };

  // Trigger Manual Backup Snapshot
  const handleCreateSnapshot = () => {
    requireAdmin(() => {
      const snap = createManualBackup();
      setImportStatus({
        type: 'success',
        message: `Snapshot cadangan '${snap.label}' berhasil dibuat & disinkronkan ke Cloud Firebase!`
      });
    });
  };

  // Restore snapshot handler
  const handleConfirmRestore = () => {
    if (!confirmRestoreSnapshot) return;
    const snapshot = confirmRestoreSnapshot;
    setConfirmRestoreSnapshot(null);
    setRestoringId(snapshot.id);
    setTimeout(() => {
      const ok = restoreBackup(snapshot.id);
      setRestoringId(null);
      if (ok) {
        setImportStatus({
          type: 'success',
          message: `Database berhasil dipulihkan ke versi '${snapshot.label}' (${snapshot.count} data warga) dan disinkronkan ke Firebase.`
        });
      } else {
        setImportStatus({
          type: 'error',
          message: 'Gagal memulihkan snapshot database. Data warga pada snapshot kosong.'
        });
      }
    }, 250);
  };

  // Download snapshot directly as Excel
  const handleDownloadSnapshotExcel = (snapshot: BackupSnapshot) => {
    if (!snapshot.residentsData || snapshot.residentsData.length === 0) {
      setImportStatus({
        type: 'error',
        message: 'Snapshot ini tidak memiliki data warga untuk diekspor.'
      });
      return;
    }
    const safeDate = snapshot.timestamp.slice(0, 10);
    exportResidentsToExcel(
      snapshot.residentsData, 
      villageProfile.namaDesa, 
      `Backup_Snapshot_Desa_${villageProfile.namaDesa}_${safeDate}_${snapshot.id.slice(-4)}.xlsx`
    );
    setImportStatus({
      type: 'success',
      message: `Berkas Excel dari snapshot '${snapshot.label}' berhasil diunduh.`
    });
  };

  // Download Sample Template for Excel import
  const handleDownloadTemplate = () => {
    const templateData = [
      {
        NIK: '8106021205740099',
        No_KK: '8106021501100099',
        Nama_Lengkap: 'Contoh Warga Baru',
        Tempat_Lahir: 'Waihatu',
        Tanggal_Lahir: '1995-06-20',
        Jenis_Kelamin: 'Laki-laki',
        Agama: 'Kristen Protestan',
        Status_Perkawinan: 'Menikah',
        Tanggal_Perkawinan: '2015-08-18',
        Kewarganegaraan: 'WNI',
        Nama_Ayah: 'Nathaniel Tetelepta',
        Nama_Ibu: 'Elizabeth Patty',
        Pendidikan: 'S1',
        Pekerjaan: 'Wirausaha',
        Hubungan_KK: 'Kepala Keluarga',
        Alamat: 'Jl. Merdeka RT 001/RW 001',
        Dusun: 'Dusun Waihatu',
        RT: '001',
        RW: '001',
        Status_Penduduk: 'Tetap',
        No_HP: '081234567890'
      }
    ];

    const ws = XLSX.utils.json_to_sheet(templateData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Template_Penduduk');
    XLSX.writeFile(wb, 'Template_Input_Penduduk_Desa_Waihatu.xlsx');
  };

  // Handle Excel Import
  const handleExcelFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const data = new Uint8Array(event.target?.result as ArrayBuffer);
        const workbook = XLSX.read(data, { type: 'array' });
        const firstSheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[firstSheetName];
        const jsonData = XLSX.utils.sheet_to_json<Record<string, unknown>>(worksheet);

        if (!jsonData || jsonData.length === 0) {
          setImportStatus({
            type: 'error',
            message: 'File Excel kosong atau format tidak sesuai.'
          });
          return;
        }

        const now = new Date().toISOString();
        const parsedResidents: Resident[] = jsonData.map((row, idx) => ({
          id: 'imp-' + Date.now() + '-' + idx,
          nik: String(row.NIK || row.nik || '').replace(/^'/, '').padStart(16, '0'),
          noKk: String(row.No_KK || row.noKk || row['No. KK'] || '').replace(/^'/, '').padStart(16, '0'),
          nama: String(row.Nama_Lengkap || row.nama || row.Nama || 'Tanpa Nama'),
          tempatLahir: String(row.Tempat_Lahir || row.tempatLahir || 'Waihatu'),
          tanggalLahir: String(row.Tanggal_Lahir || row.tanggalLahir || '2000-01-01'),
          jenisKelamin: (row.Jenis_Kelamin || row.jenisKelamin || 'Laki-laki') as Resident['jenisKelamin'],
          agama: (row.Agama || row.agama || 'Islam') as Resident['agama'],
          statusPerkawinan: (row.Status_Perkawinan || row.statusPerkawinan || 'Belum Menikah') as Resident['statusPerkawinan'],
          tanggalPerkawinan: String(row.Tanggal_Perkawinan || row.tanggalPerkawinan || ''),
          kewarganegaraan: (row.Kewarganegaraan || row.kewarganegaraan || 'WNI') as Resident['kewarganegaraan'],
          namaAyah: String(row.Nama_Ayah || row.namaAyah || '-'),
          namaIbu: String(row.Nama_Ibu || row.namaIbu || '-'),
          pendidikan: (row.Pendidikan || row.pendidikan || 'SMA/SMK') as Resident['pendidikan'],
          pekerjaan: String(row.Pekerjaan || row.pekerjaan || 'Lainnya'),
          hubunganKk: (row.Hubungan_KK || row.hubunganKk || 'Kepala Keluarga') as Resident['hubunganKk'],
          alamat: String(row.Alamat || row.alamat || 'Desa Waihatu'),
          dusun: String(row.Dusun || row.dusun || 'Dusun Waihatu'),
          rt: String(row.RT || row.rt || '001'),
          rw: String(row.RW || row.rw || '001'),
          statusPenduduk: (row.Status_Penduduk || row.statusPenduduk || 'Tetap') as Resident['statusPenduduk'],
          noHp: String(row.No_HP || row.noHp || '-'),
          createdAt: now,
          updatedAt: now
        }));

        importResidents(parsedResidents, importMode);
        setImportStatus({
          type: 'success',
          message: `Berhasil mengimpor ${parsedResidents.length} data penduduk ke database Firebase Desa Waihatu.`
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Format tidak valid';
        setImportStatus({
          type: 'error',
          message: 'Gagal memproses file Excel: ' + msg
        });
      }
    };
    reader.readAsArrayBuffer(file);
  };

  // Restore JSON Backup
  const handleRestoreJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const ok = importCloudBackupJson(String(event.target?.result || ''));
      if (ok) {
        setImportStatus({
          type: 'success',
          message: 'Berhasil merestore database dari file backup JSON dan menyinkronkannya ke Firebase.'
        });
      } else {
        setImportStatus({
          type: 'error',
          message: 'File JSON backup tidak mempunyai struktur data penduduk yang sah.'
        });
      }
    };
    reader.readAsText(file);
  };

  return (
    <div className="space-y-6" id="import-export-container">
      {/* Banner */}
      <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs">
        <h2 className="text-xl font-bold text-slate-900 tracking-tight flex items-center space-x-2">
          <ArrowUpDown className="w-5 h-5 text-emerald-600" />
          <span>Sinkronisasi Firebase, Import/Export & Backup Data</span>
        </h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Sinkronisasi real-time lintas browser via Firebase Cloud Firestore, impor/ekspor Excel, serta snapshot cadangan otomatis.
        </p>
      </div>

      {/* Status Alert if any */}
      {importStatus.type && (
        <div className={`p-4 rounded-2xl border text-xs flex items-center justify-between ${
          importStatus.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' :
          importStatus.type === 'error' ? 'bg-rose-50 border-rose-200 text-rose-800' :
          'bg-blue-50 border-blue-200 text-blue-800'
        }`}>
          <div className="flex items-center space-x-2">
            {importStatus.type === 'success' ? <CheckCircle className="w-5 h-5 text-emerald-600 shrink-0" /> : <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />}
            <span className="font-semibold">{importStatus.message}</span>
          </div>
          <button 
            onClick={() => setImportStatus({ type: null, message: '' })}
            className="text-xs font-bold hover:underline ml-4 shrink-0"
          >
            Tutup
          </button>
        </div>
      )}

      {/* Firebase Cloud Synchronization Card */}
      <div className="bg-gradient-to-r from-emerald-950 via-teal-950 to-slate-900 rounded-2xl p-5 sm:p-6 text-white shadow-md border border-emerald-800/60">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold ${
                isCloudSynced
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
              }`}>
                <Cloud className="w-3.5 h-3.5" />
                <span>{cloudStatusText}</span>
              </span>
              <span className="text-[11px] font-mono text-slate-400">
                Project: {firebaseMetadata.projectId}
              </span>
            </div>
            <h3 className="text-base sm:text-lg font-extrabold text-white">
              Database Cloud Firebase Terpusat (Lintas Browser & Perangkat)
            </h3>
            <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
              Seluruh data penduduk ({residents.length} warga), profil Desa {villageProfile.namaDesa}, akun admin, dan snapshot cadangan ({backupsList.length} versi) disinkronkan secara otomatis ke Firebase Firestore ({firebaseMetadata.databaseId}).
            </p>
            {lastCloudSyncAt && (
              <p className="text-[11px] text-emerald-300/90 flex items-center space-x-1.5">
                <Clock className="w-3.5 h-3.5" />
                <span>Sinkronisasi terakhir: {new Date(lastCloudSyncAt).toLocaleString('id-ID')}</span>
              </p>
            )}
            {syncError && (
              <p className="text-[11px] text-rose-300">Catatan koneksi: {syncError}</p>
            )}
          </div>

          <div className="shrink-0">
            <button
              onClick={handleSyncToFirebaseNow}
              disabled={isSyncing}
              className="w-full lg:w-auto px-5 py-3 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-extrabold text-xs rounded-xl shadow-lg transition flex items-center justify-center space-x-2"
              id="sync-to-firebase-btn"
            >
              <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
              <span>{isSyncing ? 'Menyinkronkan ke Firebase...' : 'Sinkronkan Semua ke Firebase'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Grid Features */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Section 1: Excel Integration & Export/Import */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs space-y-4">
          <div className="flex items-center space-x-3">
            <div className="p-3 bg-emerald-100 text-emerald-800 rounded-xl">
              <FileSpreadsheet className="w-6 h-6" />
            </div>
            <div>
              <h3 className="font-bold text-slate-900 text-base">Koneksi Database & Excel</h3>
              <p className="text-xs text-slate-500">Ekspor atau impor data penduduk dengan Microsoft Excel (.xlsx)</p>
            </div>
          </div>

          <div className="space-y-4 pt-1">
            {/* Export All Database to Excel */}
            <div className="p-4 bg-emerald-50/70 border border-emerald-200 rounded-2xl space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-emerald-950 text-xs flex items-center space-x-1.5">
                  <Download className="w-4 h-4 text-emerald-700" />
                  <span>Ekspor Seluruh Database Penduduk Ke Excel</span>
                </span>
                <span className="text-[10px] font-bold bg-emerald-200 text-emerald-800 px-2 py-0.5 rounded-full">
                  {residents.length} Data
                </span>
              </div>
              <p className="text-[11px] text-slate-600">
                Unduh seluruh isi database penduduk Desa Waihatu saat ini lengkap dengan NIK, No. KK, Tanggal Perkawinan, Kewarganegaraan, dan Nama Orang Tua ke berkas Excel (.xlsx).
              </p>
              <button
                onClick={handleExportAllToExcel}
                className="w-full py-2.5 bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs rounded-xl shadow transition flex items-center justify-center space-x-2"
                id="export-all-excel-btn"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>Unduh Seluruh Database Ke Excel (.xlsx)</span>
              </button>
            </div>

            {/* Import Excel */}
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl space-y-3">
              <span className="font-bold text-slate-800 text-xs flex items-center space-x-1.5">
                <Upload className="w-4 h-4 text-emerald-600" />
                <span>Impor / Sinkronisasi Data Excel ke Firebase</span>
              </span>

              <div className="flex items-center space-x-4 text-xs">
                <span className="font-semibold text-slate-700">Mode Impor:</span>
                <label className="flex items-center space-x-1 cursor-pointer">
                  <input
                    type="radio"
                    name="importMode"
                    value="append"
                    checked={importMode === 'append'}
                    onChange={() => setImportMode('append')}
                    className="text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>Tambahkan (Append)</span>
                </label>
                <label className="flex items-center space-x-1 cursor-pointer">
                  <input
                    type="radio"
                    name="importMode"
                    value="overwrite"
                    checked={importMode === 'overwrite'}
                    onChange={() => setImportMode('overwrite')}
                    className="text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>Ganti Semua (Overwrite)</span>
                </label>
              </div>

              <div className="border-2 border-dashed border-slate-300 rounded-xl p-4 text-center hover:border-emerald-500 transition bg-white">
                <Upload className="w-6 h-6 mx-auto text-emerald-600 mb-1" />
                <p className="font-bold text-slate-700 text-xs">Pilih berkas Excel untuk diimpor</p>
                <p className="text-[10px] text-slate-400 mt-0.5">Format .xlsx atau .csv</p>
                
                <input
                  type="file"
                  accept=".xlsx, .xls, .csv"
                  onChange={handleExcelFileUpload}
                  className="hidden"
                  id="excel-file-input"
                />
                <button
                  type="button"
                  onClick={() => requireAdmin(() => document.getElementById('excel-file-input')?.click())}
                  className="mt-2 inline-block px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold rounded-lg text-xs cursor-pointer shadow transition"
                  id="select-excel-btn"
                >
                  Pilih Berkas Excel
                </button>
              </div>

              <button
                onClick={handleDownloadTemplate}
                className="w-full py-2 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold rounded-xl transition flex items-center justify-center space-x-1.5 border border-slate-300"
                id="download-template-btn"
              >
                <FileCheck className="w-4 h-4 text-emerald-600" />
                <span>Download Template Standar Excel (.xlsx)</span>
              </button>
            </div>
          </div>
        </div>

        {/* Section 2: Backup & Restore JSON + Auto-Backup Settings */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs space-y-4">
          <div className="flex items-center space-x-3">
            <div className="p-3 bg-blue-100 text-blue-800 rounded-xl">
              <Database className="w-6 h-6" />
            </div>
            <div>
              <h3 className="font-bold text-slate-900 text-base">Backup Otomatis & Restore JSON</h3>
              <p className="text-xs text-slate-500">Cadangkan ke file JSON atau atur backup otomatis</p>
            </div>
          </div>

          <div className="space-y-4 pt-2">
            {/* Auto Backup Toggles */}
            <div className="p-4 bg-blue-50/60 rounded-xl border border-blue-200/80 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="font-bold text-slate-800 text-xs">Snapshot Otomatis Saat Perubahan Data</h4>
                  <p className="text-[11px] text-slate-500">Simpan riwayat cadangan ke Firebase setiap ada perubahan</p>
                </div>
                <input
                  type="checkbox"
                  checked={autoBackupConfig.enabled}
                  onChange={(e) => requireAdmin(() => updateAutoBackupConfig({ enabled: e.target.checked }))}
                  className="w-4 h-4 accent-emerald-600 cursor-pointer"
                  id="toggle-auto-backup"
                />
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-blue-200/60">
                <div>
                  <h4 className="font-bold text-slate-800 text-xs">Auto-Unduh Excel Saat Perubahan Data</h4>
                  <p className="text-[11px] text-slate-500">Otomatis unduh file .xlsx ke komputer tiap kali input/edit</p>
                </div>
                <input
                  type="checkbox"
                  checked={autoBackupConfig.autoDownloadExcel}
                  onChange={(e) => requireAdmin(() => updateAutoBackupConfig({ autoDownloadExcel: e.target.checked }))}
                  className="w-4 h-4 accent-emerald-600 cursor-pointer"
                  id="toggle-auto-excel"
                />
              </div>
            </div>

            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-2">
              <h4 className="font-bold text-slate-800 text-xs flex items-center space-x-1">
                <Download className="w-4 h-4 text-blue-600" />
                <span>Pencadangan Data Lengkap (Backup JSON)</span>
              </h4>
              <p className="text-[11px] text-slate-500">
                Unduh salinan cadangan lengkap seluruh data penduduk ({residents.length} data), profil desa, dan riwayat snapshot ke file JSON.
              </p>
              <button
                onClick={exportCloudBackupJson}
                className="w-full py-2.5 bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs rounded-xl shadow transition"
                id="backup-json-btn"
              >
                Unduh File Backup Database (.json)
              </button>
            </div>

            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-2">
              <h4 className="font-bold text-slate-800 text-xs flex items-center space-x-1">
                <Upload className="w-4 h-4 text-emerald-600" />
                <span>Pemulihan Data (Restore JSON ke Firebase)</span>
              </h4>
              <p className="text-[11px] text-slate-500">
                Pulihkan data dari file backup JSON sebelumnya dan sinkronkan langsung ke Firebase.
              </p>
              
              <input
                type="file"
                accept=".json"
                onChange={handleRestoreJson}
                className="hidden"
                id="restore-json-input"
              />
              <button
                type="button"
                onClick={() => requireAdmin(() => document.getElementById('restore-json-input')?.click())}
                className="w-full block text-center py-2 bg-slate-800 hover:bg-slate-700 text-white font-semibold text-xs rounded-xl cursor-pointer transition"
                id="select-json-btn"
              >
                Unggah File Restore (.json)
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Cloud Snapshot History Card */}
      <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center space-x-2.5">
            <div className="p-2.5 bg-indigo-50 text-indigo-700 rounded-xl">
              <History className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-slate-900 text-sm">Riwayat Snapshot Cadangan Cloud (Firebase)</h3>
              <p className="text-xs text-slate-500">
                Menampilkan hingga 12 titik pemulihan terbaru yang tersinkron di Firebase Firestore
              </p>
            </div>
          </div>
          <button
            onClick={handleCreateSnapshot}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl shadow transition flex items-center space-x-1.5 self-start sm:self-auto"
            id="create-snapshot-btn"
          >
            <Save className="w-4 h-4" />
            <span>Buat Snapshot Sekarang</span>
          </button>
        </div>

        {backupsList.length === 0 ? (
          <div className="text-center py-8 text-xs text-slate-400">
            Belum ada snapshot cadangan tersimpan di Firebase. Klik &quot;Buat Snapshot Sekarang&quot; untuk membuat titik pemulihan.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {backupsList.map((snap) => (
              <div key={snap.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center space-x-2">
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                      snap.type === 'manual'
                        ? 'bg-indigo-100 text-indigo-800'
                        : snap.type === 'pre-import'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-emerald-100 text-emerald-800'
                    }`}>
                      {snap.type}
                    </span>
                    <span className="font-bold text-xs text-slate-800">{snap.label}</span>
                  </div>
                  <div className="text-[11px] text-slate-500 flex items-center space-x-3">
                    <span>{new Date(snap.timestamp).toLocaleString('id-ID')}</span>
                    <span>•</span>
                    <span>{snap.count} Warga</span>
                    <span>•</span>
                    <span>{snap.sizeKb} KB</span>
                  </div>
                </div>

                <div className="flex items-center space-x-2">
                  <button
                    onClick={() => handleDownloadSnapshotExcel(snap)}
                    className="px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg text-[11px] font-semibold flex items-center space-x-1 transition"
                    title="Unduh Snapshot ke Excel"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>Excel</span>
                  </button>
                  <button
                    onClick={() => requireAdmin(() => setConfirmRestoreSnapshot(snap))}
                    disabled={restoringId === snap.id}
                    className="px-2.5 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded-lg text-[11px] font-semibold flex items-center space-x-1 transition"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{restoringId === snap.id ? 'Memulihkan...' : 'Pulihkan'}</span>
                  </button>
                  <button
                    onClick={() => requireAdmin(() => {
                      if (deletingSnapshotId === snap.id) {
                        deleteBackup(snap.id);
                        setDeletingSnapshotId(null);
                      } else {
                        setDeletingSnapshotId(snap.id);
                      }
                    })}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold flex items-center space-x-1 transition border ${
                      deletingSnapshotId === snap.id
                        ? 'bg-rose-600 text-white border-rose-600'
                        : 'bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-200'
                    }`}
                    title="Hapus Snapshot"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {deletingSnapshotId === snap.id && <span>Konfirmasi Hapus</span>}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Guide Card: Panduan Integrasi Database ↔ Excel */}
      <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs space-y-3">
        <h3 className="font-bold text-slate-900 text-sm flex items-center space-x-2">
          <FileText className="w-4 h-4 text-emerald-600" />
          <span>Panduan Format & Pemetaaan Kolom Excel Ke Database</span>
        </h3>
        <p className="text-xs text-slate-600 leading-relaxed">
          Sistem SIPENDUK mendukung impor & ekspor data secara otomatis. Saat mengimpor berkas Excel (.xlsx / .csv), pastikan baris pertama (header) menggunakan nama kolom berikut:
        </p>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-[11px] border-collapse">
            <thead>
              <tr className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                <th className="p-2">Nama Kolom Excel</th>
                <th className="p-2">Atribut Database</th>
                <th className="p-2">Format / Nilai Valid</th>
                <th className="p-2">Keterangan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              <tr>
                <td className="p-2 font-mono font-bold text-emerald-800">NIK</td>
                <td className="p-2 font-mono">nik</td>
                <td className="p-2">16 Digit Angka</td>
                <td className="p-2 text-slate-500">Nomor Induk Kependudukan Wajib</td>
              </tr>
              <tr className="bg-slate-50/50">
                <td className="p-2 font-mono font-bold text-emerald-800">No_KK</td>
                <td className="p-2 font-mono">noKk</td>
                <td className="p-2">16 Digit Angka</td>
                <td className="p-2 text-slate-500">Nomor Kartu Keluarga Wajib</td>
              </tr>
              <tr>
                <td className="p-2 font-mono font-bold text-emerald-800">Nama_Lengkap</td>
                <td className="p-2 font-mono">nama</td>
                <td className="p-2">Teks (Nama Warga)</td>
                <td className="p-2 text-slate-500">Nama lengkap sesuai KTP/KK</td>
              </tr>
              <tr className="bg-slate-50/50">
                <td className="p-2 font-mono font-bold text-emerald-800">Tanggal_Lahir</td>
                <td className="p-2 font-mono">tanggalLahir</td>
                <td className="p-2">YYYY-MM-DD</td>
                <td className="p-2 text-slate-500">Format tanggal ISO (misal: 1990-05-15)</td>
              </tr>
              <tr>
                <td className="p-2 font-mono font-bold text-emerald-800">Jenis_Kelamin</td>
                <td className="p-2 font-mono">jenisKelamin</td>
                <td className="p-2">Laki-laki / Perempuan</td>
                <td className="p-2 text-slate-500">Pilihan jenis kelamin</td>
              </tr>
              <tr className="bg-slate-50/50">
                <td className="p-2 font-mono font-bold text-emerald-800">Kewarganegaraan</td>
                <td className="p-2 font-mono">kewarganegaraan</td>
                <td className="p-2">WNI / WNA</td>
                <td className="p-2 text-slate-500">Status kewarganegaraan (default: WNI)</td>
              </tr>
              <tr>
                <td className="p-2 font-mono font-bold text-emerald-800">Nama_Ayah / Nama_Ibu</td>
                <td className="p-2 font-mono">namaAyah / namaIbu</td>
                <td className="p-2">Teks Nama Orang Tua</td>
                <td className="p-2 text-slate-500">Diisi nama lengkap Ayah/Ibu kandung</td>
              </tr>
              <tr className="bg-slate-50/50">
                <td className="p-2 font-mono font-bold text-emerald-800">Hubungan_KK</td>
                <td className="p-2 font-mono">hubunganKk</td>
                <td className="p-2">Kepala Keluarga / Istri / Anak / dll</td>
                <td className="p-2 text-slate-500">Kedudukan dalam Kartu Keluarga</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Restore Confirmation Modal */}
      {confirmRestoreSnapshot && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <h3 className="text-lg font-bold text-slate-900">Konfirmasi Pemulihan Snapshot</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Apakah Anda yakin ingin memulihkan database ke versi <strong>{confirmRestoreSnapshot.label}</strong> ({confirmRestoreSnapshot.count} warga)? Data di Firebase saat ini akan diperbarui sesuai snapshot tersebut.
            </p>
            <div className="flex items-center justify-end space-x-2 pt-2">
              <button
                onClick={() => setConfirmRestoreSnapshot(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition"
              >
                Batal
              </button>
              <button
                onClick={handleConfirmRestore}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl shadow transition"
              >
                Ya, Pulihkan Sekarang
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
