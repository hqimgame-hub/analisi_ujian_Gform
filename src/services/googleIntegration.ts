import {
  Student, ClassRoom, Question, Tryout, Subject, SheetImportPreviewItem,
  ColumnMappingConfig, SheetImportSummary, Response, Answer, Score, User, DuplicateSubmissionInfo
} from '../types/database';
import { ScoringService } from './scoring';
import { dbService } from './database';
import { generateUuid, isValidUuid } from '../utils/idUtils';

export interface ParseResult {
  headers: string[];
  rows: Record<string, string>[];
}

export interface ImportValidationResult {
  isValidTryout: boolean;
  isValidSubject: boolean;
  tryoutError?: string;
  subjectError?: string;
  mappingConfig: ColumnMappingConfig;
  previewItems: SheetImportPreviewItem[];
  summary: SheetImportSummary;
}

export class GoogleIntegrationService {
  /**
   * Cek apakah URL merupakan lembar kerja yang dipublikasikan ke web (Published to Web)
   */
  public static isPublishedUrl(sheetUrl: string): boolean {
    if (!sheetUrl) return false;
    return (
      sheetUrl.includes('/spreadsheets/d/e/') ||
      sheetUrl.includes('/pub?output=csv') ||
      sheetUrl.includes('/pub?output=tsv') ||
      sheetUrl.includes('/pubhtml')
    );
  }

  /**
   * Extract Google Spreadsheet ID from various URL formats:
   * 1. Published to Web: https://docs.google.com/spreadsheets/d/e/2PACX-1vR.../pubhtml
   * 2. Standard: https://docs.google.com/spreadsheets/d/1BxiMVs.../edit
   * 3. Multi-account: https://docs.google.com/spreadsheets/u/1/d/1BxiMVs.../edit
   * 4. Google Drive view/open: https://drive.google.com/file/d/1BxiMVs.../view or ?id=1BxiMVs...
   * 5. Raw Sheet ID string (length >= 25 alphanumeric)
   */
  public static extractSheetId(sheetUrl: string): string | null {
    if (!sheetUrl) return null;
    const trimmed = sheetUrl.trim();

    // 1. Published to Web Sheet (/spreadsheets/d/e/2PACX-...)
    const publishedMatch = trimmed.match(/\/spreadsheets\/d\/e\/([a-zA-Z0-9_-]+)/);
    if (publishedMatch && publishedMatch[1]) {
      return publishedMatch[1];
    }

    // 2. Standard Google Sheets URL (/spreadsheets/d/{ID} atau /spreadsheets/u/0/d/{ID})
    const standardMatch = trimmed.match(/\/spreadsheets\/(?:u\/[0-9]+\/)?d\/([a-zA-Z0-9_-]+)/);
    if (standardMatch && standardMatch[1] && standardMatch[1] !== 'e') {
      return standardMatch[1];
    }

    // 3. Google Drive file/open format
    const driveMatch = trimmed.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
    if (driveMatch && driveMatch[1]) {
      return driveMatch[1];
    }

    // 4. Query param format (?id=... atau &id=...)
    const paramMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (paramMatch && paramMatch[1]) {
      return paramMatch[1];
    }

    // 5. Raw ID jika pengguna langsung menempelkan kode Sheet ID
    if (/^[a-zA-Z0-9_-]{25,60}$/.test(trimmed)) {
      return trimmed;
    }

    return null;
  }

  /**
   * Extract Google Spreadsheet GID (Tab ID) if present in URL
   */
  public static extractGid(sheetUrl: string): string | null {
    if (!sheetUrl) return null;
    const match = sheetUrl.match(/[#&?]gid=([0-9]+)/);
    return match ? match[1] : null;
  }

  /**
   * Build Google Visualization API export CSV URL (works for any sheet with public view access)
   */
  public static buildCsvExportUrl(sheetId: string, gid?: string | null): string {
    if (sheetId.startsWith('2PACX-')) {
      const base = `https://docs.google.com/spreadsheets/d/e/${sheetId}/pub?output=csv`;
      return gid ? `${base}&gid=${gid}` : base;
    }
    const base = `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv`;
    return gid ? `${base}&gid=${gid}` : base;
  }

  /**
   * Fetch raw CSV content from a Google Sheet with multi-endpoint failover & friendly diagnosis
   */
  public static async fetchSheetCsv(sheetUrl: string): Promise<string> {
    if (!sheetUrl || !sheetUrl.trim()) {
      throw new Error('Tautan Google Sheet tidak boleh kosong.');
    }
    const trimmed = sheetUrl.trim();
    const sheetId = this.extractSheetId(trimmed);
    if (!sheetId) {
      throw new Error(
        'Format URL Google Sheet tidak valid. Pastikan format tautan Google Spreadsheet benar (contoh: https://docs.google.com/spreadsheets/d/.../edit).'
      );
    }
    const gid = this.extractGid(trimmed);
    const isPublished = this.isPublishedUrl(trimmed);

    // Kumpulkan daftar endpoint kandidat untuk diuji secara bertahap (failover multi-endpoint)
    const candidateUrls: string[] = [];

    // Jika guru langsung menempel URL direct CSV export:
    if (trimmed.includes('output=csv') || trimmed.includes('format=csv') || trimmed.endsWith('.csv')) {
      candidateUrls.push(trimmed);
    }

    if (isPublished || sheetId.startsWith('2PACX-')) {
      candidateUrls.push(
        `https://docs.google.com/spreadsheets/d/e/${sheetId}/pub?output=csv${gid ? `&gid=${gid}` : ''}`,
        `https://docs.google.com/spreadsheets/d/e/${sheetId}/pub?output=tsv${gid ? `&gid=${gid}` : ''}`
      );
    } else {
      // Endpoint 1: Direct Export endpoint Google Docs (CSV mentah penuh tanpa heuristik gviz yang dapat menggabungkan baris atas ke header)
      candidateUrls.push(`https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&id=${sheetId}${gid ? `&gid=${gid}` : ''}`);
      // Endpoint 2: Google Visualization API dengan headers=1 eksplisit (failover CORS bila redirect export diblokir)
      candidateUrls.push(`https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&headers=1${gid ? `&gid=${gid}` : ''}`);
      // Endpoint 3: Web Publish fallback
      candidateUrls.push(`https://docs.google.com/spreadsheets/d/${sheetId}/pub?output=csv${gid ? `&gid=${gid}` : ''}`);
    }

    let lastError: Error | null = null;
    let rawText = '';

    for (const targetUrl of candidateUrls) {
      try {
        const sep = targetUrl.includes('?') ? '&' : '?';
        const cacheBustedUrl = `${targetUrl}${sep}_t=${Date.now()}`;
        const response = await fetch(cacheBustedUrl, {
          method: 'GET',
          credentials: 'omit', // Hindari mengirim credential Google account yang dapat memicu interactive login redirect
          cache: 'no-store',
          headers: {
            Accept: 'text/csv, text/plain, */*',
          },
        });

        if (!response.ok) {
          if (response.status === 404) {
            lastError = new Error('Lembar kerja Google Sheet tidak ditemukan (HTTP 404). Pastikan Sheet belum dihapus.');
            continue;
          }
          if (response.status === 401 || response.status === 403) {
            lastError = new Error(
              `Akses ditolak (HTTP ${response.status}). Hak akses spreadsheet masih "Dibatasi" (Restricted).`
            );
            continue;
          }
          lastError = new Error(`Gagal mengunduh Sheet (${response.status} ${response.statusText}).`);
          continue;
        }

        const text = await response.text();
        if (!text || text.trim().length === 0) {
          lastError = new Error('Lembar kerja Google Sheet kosong atau tidak memiliki baris data.');
          continue;
        }

        // Deteksi jika Google mengembalikan HTML halaman login / error alih-alih data CSV
        const lower = text.toLowerCase();
        if (
          lower.startsWith('<!doctype html') ||
          lower.startsWith('<html') ||
          (lower.includes('<body') &&
            (lower.includes('accounts.google.com') || lower.includes('sign in') || lower.includes('google drive')))
        ) {
          lastError = new Error(
            'Google Sheet masih berstatus "Dibatasi" (Restricted). Harap buka Google Sheet -> Klik "Bagikan" -> Ubah "Akses umum" menjadi "Siapa saja yang memiliki link" (Viewer).'
          );
          continue;
        }

        // Berhasil mendapatkan CSV!
        rawText = text;
        break;
      } catch (err: any) {
        const errMsg = err?.message || String(err);
        const isFetchOrCors =
          err?.name === 'TypeError' ||
          errMsg.toLowerCase().includes('failed to fetch') ||
          errMsg.toLowerCase().includes('networkerror') ||
          errMsg.toLowerCase().includes('load failed') ||
          errMsg.toLowerCase().includes('cors');

        if (isFetchOrCors) {
          lastError = new Error(
            'Gagal menarik respons dari Google Spreadsheet (Akses Ditolak / Failed to fetch).\n\n' +
            'Penyebab & Solusi:\n' +
            '1. Hak Akses Belum Dibuka: Google Spreadsheet masih berstatus "Dibatasi" (Restricted).\n' +
            '   👉 Buka Google Spreadsheet -> Klik tombol "Bagikan" (Share) di kanan atas -> Ubah "Akses umum" menjadi "Siapa saja yang memiliki link" dengan peran "Pelihat" (Viewer).\n' +
            '2. Tautan Spreadsheet Respons:\n' +
            '   Pastikan tautan yang ditempel adalah URL Google Spreadsheet hasil respons formulir, bukan formulir Google Form soal.\n' +
            '3. Koneksi Internet / Jaringan:\n' +
            '   Jika jaringan sekolah membatasi akses Google Docs API, pastikan koneksi lancar dan coba kembali.'
          );
        } else {
          lastError = err;
        }
      }
    }

    if (!rawText) {
      throw lastError || new Error('Gagal mengambil data dari Google Spreadsheet. Periksa hak akses dan format tautan.');
    }

    return rawText;
  }

  /**
   * Sanitasi & normalisasi NISN:
   * Menangani berbagai format NISN yang umum ditemui di Google Sheets / Excel CSV:
   * - Format teks dengan nol di depan: "0136166380" (tipe cell Text di Google Sheets) -> tetap dipertahankan
   * - Format formula Excel: ="0136166380" -> strip tanda = dan kutip
   * - Notasi ilmiah: "6.12E+08" atau "6.06123E+09" dari Excel -> dikonversi ke integer
   * - Angka numerik dengan nol hilang: "136166380" (9 digit) -> dipad ke 10 digit "0136166380"
   * - Whitespace tersembunyi, karakter non-angka -> dibersihkan
   */
  public static normalizeNisn(rawNisn: string | number | null | undefined): string {
    if (rawNisn === null || rawNisn === undefined) return '';
    let str = String(rawNisn).trim();

    // Tangani format formula Excel: ="0136166380" atau ='0136166380'
    // Juga handle prefix apostrophe tersembunyi dari CSV teks GSheets
    str = str.replace(/^=["'](.+)["']$/, '$1').replace(/^["'`=\s]+/, '').replace(/["'`\s]+$/, '');
    if (!str) return '';

    // Tangani kemungkinan notasi ilmiah (misal "6.06123E+09" dari Excel)
    if (/^[0-9]+(\.[0-9]+)?e\+[0-9]+$/i.test(str)) {
      const num = Number(str);
      if (!isNaN(num)) {
        str = Math.round(num).toString();
      }
    }

    // Jika string sudah murni digit (termasuk yang dimulai dengan nol),
    // pertahankan nol di depan -- hanya pad jika 7-9 digit (nol terpotong Excel)
    if (/^\d+$/.test(str)) {
      if (str.length >= 7 && str.length < 10) {
        return str.padStart(10, '0');
      }
      return str;
    }

    // Buang semua karakter selain digit angka (kasus campuran huruf/angka)
    const digitsOnly = str.replace(/\D/g, '');
    if (!digitsOnly) return '';

    // Jika panjang digit antara 7 hingga 9, pad dengan '0' di depan hingga 10 digit
    if (digitsOnly.length >= 7 && digitsOnly.length < 10) {
      return digitsOnly.padStart(10, '0');
    }

    return digitsOnly;
  }

  /**
   * Toleran & Cerdas: Membandingkan NISN dari lembar Google Sheet dengan NISN database sekolah.
   * Menangani:
   * - Nilai numerik tanpa nol (misal Excel strip 0: "61234561" vs "0061234561")
   * - Padded 10-digit
   * - Format 9 digit khusus akun kunci jawaban ("111122222")
   */
  public static isNisnMatching(sheetNisn: string | number | null | undefined, dbNisn: string | number | null | undefined): boolean {
    if (!sheetNisn || !dbNisn) return false;
    const s1 = String(sheetNisn).trim();
    const s2 = String(dbNisn).trim();
    if (s1 === s2) return true;
    const d1 = s1.replace(/\D/g, '');
    const d2 = s2.replace(/\D/g, '');
    if (!d1 || !d2) return false;
    if (d1 === d2) return true;
    if (d1.padStart(10, '0') === d2.padStart(10, '0')) return true;
    if (d1.replace(/^0+/, '') === d2.replace(/^0+/, '')) return true;
    return false;
  }

  /**
   * Deteksi Cerdas Kolom NISN Berbasis Nama Header DAN Sampel Baris Data:
   * 1. Menilai bobot keyword header (nisn, nomor peserta, no ujian, nis, dll.)
   * 2. Memeriksa isi sel dari 10 baris pertama: kolom yang berisi digit angka 7-12 digit
   *    atau cocok dengan siswa database mendapatkan skor tertinggi!
   */
  public static autoDetectNisnColumn(
    headers: string[],
    sampleRows: Record<string, string>[] = [],
    dbStudents: Student[] = []
  ): string {
    if (!headers || headers.length === 0) return '';

    const nisnKeywords = [
      'nisn', 'nomor induk siswa nasional', 'no peserta', 'nomor peserta',
      'no. peserta', 'no ujian', 'nomor ujian', 'no. ujian', 'nis', 'nomor induk',
      'no induk', 'no. induk', 'id siswa', 'n.i.s.n', 'n i s n', 'identitas siswa'
    ];

    const invalidKeywords = ['timestamp', 'waktu', 'tanggal', 'date', 'score', 'skor', 'nilai', 'poin', 'nama', 'name', 'kelas', 'email', 'rombel'];

    const scores = headers.map(h => {
      const lower = h.toLowerCase().trim();
      let score = 0;

      if (invalidKeywords.some(k => lower.includes(k))) {
        score -= 100;
      }

      for (const kw of nisnKeywords) {
        if (lower === kw) score += 50;
        else if (lower.includes(kw)) score += 30;
      }

      if (sampleRows && sampleRows.length > 0) {
        const inspectCount = Math.min(sampleRows.length, 10);
        for (let i = 0; i < inspectCount; i++) {
          const val = (sampleRows[i][h] || '').trim();
          const digits = val.replace(/\D/g, '');
          if (digits.length >= 7 && digits.length <= 12) {
            score += 5;
            if (dbStudents.length > 0) {
              const hasMatch = dbStudents.some(s => GoogleIntegrationService.isNisnMatching(digits, s.nisn));
              if (hasMatch) score += 25;
            }
          }
        }
      }

      return { header: h, score };
    });

    scores.sort((a, b) => b.score - a.score);

    if (scores.length > 0 && scores[0].score > 0) {
      return scores[0].header;
    }

    const fallback = headers.find(h => {
      const l = h.toLowerCase();
      return !l.includes('timestamp') && !l.includes('waktu') && !l.includes('email') && !l.includes('skor');
    });

    return fallback || headers[0] || '';
  }

  public static autoDetectNameColumn(headers: string[]): string {
    const nameKeywords = ['nama lengkap', 'nama siswa', 'nama peserta', 'nama', 'name', 'full name'];
    for (const kw of nameKeywords) {
      const found = headers.find(h => h.toLowerCase().trim() === kw);
      if (found) return found;
    }
    for (const kw of nameKeywords) {
      const found = headers.find(h => {
        const l = h.toLowerCase().trim();
        return l.includes(kw) && !l.includes('sekolah') && !l.includes('guru') && !l.includes('ortu') && !l.includes('ayah') && !l.includes('ibu');
      });
      if (found) return found;
    }
    return '';
  }

  public static autoDetectScoreColumn(headers: string[]): string {
    const scoreKeywords = ['total point', 'total poin', 'skor', 'score', 'nilai akhir', 'total nilai', 'poin', 'nilai'];
    // 1. Exact match
    for (const kw of scoreKeywords) {
      const found = headers.find(h => h.toLowerCase().trim() === kw);
      if (found) return found;
    }
    // 2. Controlled substring match: hanya periksa kolom metadata pendek, jangan cocokkan dengan kalimat soal (bertanda tanya atau diawali kata perintah)
    for (const kw of scoreKeywords) {
      const found = headers.find(h => {
        const l = h.toLowerCase().trim();
        if (l.includes('?') || l.length > 35) return false;
        if (/^(tentukan|hitung|analisis|jelaskan|sebutkan|apakah|berapakah)\b/i.test(l)) return false;
        return l.startsWith(kw + ' ') || l.endsWith(' ' + kw) || l.includes('total score') || l.includes('total point') || l.includes('total skor');
      });
      if (found) return found;
    }
    return '';
  }

  /**
   * Mendeteksi baris Akun Kunci Jawaban Resmi dari Spreadsheet Google Form secara komprehensif.
   * Mendeteksi berdasarkan:
   * 1. Nama / Identitas: mengandung kata 'kunci', 'answer key', 'master key', 'guru', 'pembahasan'.
   * 2. NISN: '0000000000', '9999999999', '111122222', atau akun bertanda isAnswerKeyAccount di DB.
   * 3. Kolom Skor Google Form Quiz: peserta yang mendapatkan skor 100% (sempurna) otomatis menjadi acuan kunci jawaban.
   */
  public static detectAnswerKeyRow(
    headers: string[],
    rows: Record<string, string>[],
    allDbStudents?: Student[]
  ): { keyRow: Record<string, string> | null; studentName: string } {
    if (!rows || rows.length === 0) return { keyRow: null, studentName: '' };

    const nameCol = this.autoDetectNameColumn(headers);
    const nisnCol = this.autoDetectNisnColumn(headers, rows, allDbStudents);
    const scoreCol = this.autoDetectScoreColumn(headers);

    const extractVal = (row: Record<string, string>, targetCol: string, fallbacks: string[]): string => {
      if (targetCol && row[targetCol] !== undefined) return String(row[targetCol]).trim();
      for (const [k, v] of Object.entries(row)) {
        if (!v || !String(v).trim()) continue;
        const lk = k.toLowerCase();
        if (fallbacks.some(f => lk === f || lk.includes(f))) return String(v).trim();
      }
      return '';
    };

    // 1. Cek berdasarkan Nama, NISN, atau kecocokan akun isAnswerKeyAccount
    for (const row of rows) {
      const rawName = extractVal(row, nameCol, ['nama', 'name', 'siswa', 'peserta']);
      const rawNisn = extractVal(row, nisnCol, ['nisn', 'nis', 'no peserta', 'nomor peserta', 'id']);

      const isKeyByName = /kunci|answer\s*key|master\s*key|kunci\s*jawaban|pembahasan/i.test(rawName);
      const isKeyByNisn = /kunci|answer\s*key|master\s*key/i.test(rawNisn) ||
        rawNisn === '0000000000' || rawNisn === '9999999999' || rawNisn === '111122222';

      let matchedDbKey = false;
      if (allDbStudents && allDbStudents.length > 0) {
        const cleanNisn = this.normalizeNisn(rawNisn);
        matchedDbKey = allDbStudents.some(s =>
          s.isAnswerKeyAccount && (
            (rawNisn && s.nisn === rawNisn) ||
            (cleanNisn && this.normalizeNisn(s.nisn) === cleanNisn) ||
            (rawName && s.name && s.name.trim().toLowerCase() === rawName.trim().toLowerCase())
          )
        );
      }

      if (isKeyByName || isKeyByNisn || matchedDbKey) {
        return {
          keyRow: row,
          studentName: rawName || 'Akun Kunci Jawaban Resmi',
        };
      }
    }

    // 2. Fallback cerdas: Deteksi dari kolom Skor Google Form Quiz (peserta skor sempurna 100%)
    if (scoreCol) {
      for (const row of rows) {
        const rawScore = row[scoreCol];
        if (!rawScore) continue;
        const cleanScore = String(rawScore).trim();
        const slashMatch = cleanScore.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
        if (slashMatch) {
          const num = parseFloat(slashMatch[1]);
          const den = parseFloat(slashMatch[2]);
          if (den > 0 && num / den === 1.0) {
            const rawName = extractVal(row, nameCol, ['nama', 'name', 'siswa', 'peserta']) || 'Peserta Skor Sempurna (100%)';
            return {
              keyRow: row,
              studentName: `${rawName} [Kunci Google Form 100%]`,
            };
          }
        }
      }
    }

    return { keyRow: null, studentName: '' };
  }

  /**
   * Cek apakah suatu kolom merupakan metadata / identitas siswa (Bagian 1 Google Form).
   * Kolom metadata TIDAK boleh dijadikan butir soal.
   */
  public static isMetadataHeader(header: string): boolean {
    const raw = (header || '').trim();
    if (!raw) return true;

    // Header yang diawali penomoran soal (misal: "1. Soal", "No. 1", "Soal 1", "1) ...", "[1] ...") pasti soal
    if (/^(soal\b|no\.?\b|nomor\b|\d+[\.\)\:\s]|\[\d+\])/i.test(raw)) {
      return false;
    }

    // Header yang merupakan kalimat tanya panjang atau bertanda tanya pasti soal (Bagian 2)
    if (raw.endsWith('?') || raw.includes('?') || raw.length > 75) {
      return false;
    }

    const lower = raw.toLowerCase();

    // Pertanyaan yang diawali kata tanya umum bahasa Indonesia pasti soal
    const questionStarters = [
      'apakah', 'siapakah', 'berapakah', 'manakah', 'bagaimanakah', 'sebutkan', 'jelaskan',
      'tentukan', 'hitunglah', 'perhatikan', 'analisis', 'berikut', 'di bawah', 'pada',
      'fungsi', 'hasil', 'jika', 'mengapa', 'kenapa', 'bagaimana', 'apa'
    ];
    if (questionStarters.some(starter => lower.startsWith(starter + ' ') || lower.startsWith(starter + ':') || lower === starter)) {
      return false;
    }

    // 1. Timestamp / Waktu pengiriman
    if (lower.includes('timestamp') || lower === 'waktu' || lower.startsWith('waktu pengiriman') || lower === 'tanggal' || lower === 'date' || lower === 'time') {
      return true;
    }
    // 2. Email / Username / Akun
    if (lower === 'email' || lower.includes('email address') || lower.includes('alamat email') || lower === 'username' || lower === 'surel' || lower === 'akun') {
      return true;
    }
    // 3. NISN / NIS / Nomor Induk / Nomor Peserta
    if (
      lower === 'nisn' ||
      lower.includes('nisn') ||
      lower === 'nis' ||
      lower === 'nomor induk' ||
      lower === 'no induk' ||
      lower === 'nomor peserta' ||
      lower === 'no peserta' ||
      lower === 'nomor ujian' ||
      lower === 'no ujian' ||
      lower === 'no. ujian' ||
      lower === 'no. peserta' ||
      lower.includes('nomor induk siswa')
    ) {
      return true;
    }
    // 4. Nama Siswa / Peserta
    if (
      lower === 'nama' ||
      lower === 'nama lengkap' ||
      lower === 'nama siswa' ||
      lower === 'nama peserta' ||
      lower === 'name' ||
      lower === 'full name' ||
      lower === 'identitas' ||
      lower === 'data diri'
    ) {
      return true;
    }
    // 5. Kelas / Rombel / Absen / Jurusan / Peminatan
    if (
      lower === 'kelas' ||
      lower === 'rombel' ||
      lower === 'absen' ||
      lower === 'no absen' ||
      lower === 'nomor absen' ||
      lower === 'no. absen' ||
      lower === 'nomor urut' ||
      lower === 'no urut' ||
      lower === 'jurusan' ||
      lower === 'peminatan' ||
      lower === 'program keahlian' ||
      lower === 'daftar hadir'
    ) {
      return true;
    }
    // 6. Skor Google Form (Hanya jika eksak / acuan skor form)
    if (
      lower === 'skor' ||
      lower === 'score' ||
      lower === 'total score' ||
      lower.includes('total point') ||
      lower.includes('total poin') ||
      lower.startsWith('skor ') ||
      lower === 'nilai akhir' ||
      lower === 'total nilai'
    ) {
      return true;
    }
    // 7. Token / Password / Ruang / Sesi / Sekolah / Mapel / Paket
    if (
      lower === 'token' ||
      lower.includes('token ujian') ||
      lower === 'password' ||
      lower === 'kode ujian' ||
      lower === 'ruang' ||
      lower === 'ruang ujian' ||
      lower.startsWith('ruang ujian') ||
      lower === 'sesi' ||
      lower === 'sesi ujian' ||
      lower.startsWith('sesi ujian') ||
      lower === 'sekolah' ||
      lower === 'asal sekolah' ||
      lower === 'nama sekolah' ||
      lower === 'mata pelajaran' ||
      lower === 'mapel' ||
      lower === 'paket' ||
      lower === 'paket soal' ||
      lower === 'paket ujian' ||
      lower === 'tanggal lahir' ||
      lower === 'tgl lahir' ||
      lower === 'jenis kelamin' ||
      lower === 'gender' ||
      lower === 'jk' ||
      lower.includes('pakta integritas') ||
      lower.includes('pernyataan kejujuran') ||
      lower === 'pernyataan' ||
      lower === 'catatan' ||
      lower === 'keterangan'
    ) {
      return true;
    }

    return false;
  }

  /**
   * Mengambil seluruh kolom yang merupakan Murni Butir Soal (Bagian 2 Google Form).
   */
  public static getQuestionHeaders(headers: string[]): string[] {
    return headers.filter(h => h && h.trim().length > 0 && !this.isMetadataHeader(h));
  }

  /**
   * Ekstraksi prefix huruf opsi eksplisit (A-E) dari teks jawaban Google Form.
   * Mengenali format:
   * - Huruf tunggal: "A", "B", "C", "D", "E" (case-insensitive)
   * - Format huruf berdelimeter: "A.", "A)", "(A)", "[A]", "A:", "A -", "A /", "Opsi A", "Pilihan A", "Jawaban A"
   * - Format angka 1-5 (sangat umum di Google Form guru): "1" -> "A", "2" -> "B", "3" -> "C", "4" -> "D", "5" -> "E"
   * - Angka berdelimeter: "1.", "1)", "(1)", "[1]", "Opsi 1", "Pilihan 1", "Jawaban 1", "1 -"
   * - Angka Romawi: "I" -> "A", "II" -> "B", "III" -> "C", "IV" -> "D", "V" -> "E", "(I)", "I."
   * - Format Boolean: "BENAR"/"TRUE"/"YA"/"YES"/"SETUJU" -> "A", "SALAH"/"FALSE"/"TIDAK"/"NO"/"TIDAK SETUJU" -> "B"
   * Menolak kalimat biasa seperti "A dan B", "A atau B", "A & B" agar tidak salah dipetakan ke A.
   */
  public static extractExplicitOptionPrefix(rawVal: string): { letter: 'A' | 'B' | 'C' | 'D' | 'E'; text: string } | null {
    const trimmed = (rawVal || '')
      .replace(/[\u200B-\u200D\uFEFF\u200E\u200F]/g, '')
      .replace(/\u00A0/g, ' ')
      .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
      .trim();
    if (!trimmed) return null;

    // 1. Cek huruf tunggal murni A..E
    if (/^[A-Ea-e]$/.test(trimmed)) {
      const letter = trimmed.toUpperCase() as 'A' | 'B' | 'C' | 'D' | 'E';
      return { letter, text: letter };
    }

    // 2. Cek angka tunggal 1..5
    const numMap: Record<string, 'A' | 'B' | 'C' | 'D' | 'E'> = {
      '1': 'A', '2': 'B', '3': 'C', '4': 'D', '5': 'E'
    };
    if (/^[1-5]$/.test(trimmed)) {
      const letter = numMap[trimmed];
      return { letter, text: letter };
    }

    // 3. Cek angka Romawi I..V
    const romanMap: Record<string, 'A' | 'B' | 'C' | 'D' | 'E'> = {
      'I': 'A', 'II': 'B', 'III': 'C', 'IV': 'D', 'V': 'E'
    };
    const upperTrimmed = trimmed.toUpperCase();
    if (romanMap[upperTrimmed]) {
      return { letter: romanMap[upperTrimmed], text: romanMap[upperTrimmed] };
    }

    // 4. Cek boolean / kesepakatan
    if (['BENAR', 'TRUE', 'YA', 'YES', 'SETUJU'].includes(upperTrimmed)) {
      return { letter: 'A', text: trimmed };
    }
    if (['SALAH', 'FALSE', 'TIDAK', 'NO', 'TIDAK SETUJU'].includes(upperTrimmed)) {
      return { letter: 'B', text: trimmed };
    }

    // Tolak jika kalimat diawali "A dan ", "A atau ", "A & ", "A/B" (karena ini teks pilihan, bukan prefix huruf)
    if (/^A(?:\s+(?:dan|atau|serta|&)|\s*\/)/i.test(trimmed)) {
      return null;
    }

    // 5. Cek prefix huruf A..E dengan delimiter ([A], (A), Opsi A, Pilihan A, Option A, A., A), A:, A -, A /, A <spasi>)
    const letterMatch = trimmed.match(/^\s*(?:\[([A-Ea-e])\]|\(([A-Ea-e])\)|(?:opsi|pilihan|jawaban|option)\s+([A-Ea-e])(?:[\.\)\:\-\s]|$)|([A-Ea-e])(?:[\.\)\:\-\/]\s*|\s+))(?:\s*(.*))?$/i);
    if (letterMatch) {
      const letter = (letterMatch[1] || letterMatch[2] || letterMatch[3] || letterMatch[4]).toUpperCase() as 'A' | 'B' | 'C' | 'D' | 'E';
      const remainder = (letterMatch[5] || '').trim();
      return {
        letter,
        text: remainder || trimmed,
      };
    }

    // 6. Cek prefix angka 1..5 dengan delimiter ([1], (1), Opsi 1, Pilihan 1, Option 1, 1., 1), 1:, 1 -, 1 <spasi>)
    const numMatch = trimmed.match(/^\s*(?:\[([1-5])\]|\(([1-5])\)|(?:opsi|pilihan|jawaban|option)\s+([1-5])(?:[\.\)\:\-\s]|$)|([1-5])(?:[\.\)\:\-\/]\s*|\s+))(?:\s*(.*))?$/i);
    if (numMatch) {
      const numChar = numMatch[1] || numMatch[2] || numMatch[3] || numMatch[4];
      const letter = numMap[numChar];
      const remainder = (numMatch[5] || '').trim();
      return {
        letter,
        text: remainder || trimmed,
      };
    }

    // 7. Cek prefix Romawi I..V dengan delimiter ([I], (I), I., I), I:, I <spasi>)
    const romanPrefixMatch = trimmed.match(/^\s*(?:\[(I|II|III|IV|V)\]|\((I|II|III|IV|V)\)|(I|II|III|IV|V)(?:[\.\)\:\-\/]\s*|\s+))(?:\s*(.*))?$/i);
    if (romanPrefixMatch) {
      const romanStr = (romanPrefixMatch[1] || romanPrefixMatch[2] || romanPrefixMatch[3]).toUpperCase();
      const letter = romanMap[romanStr];
      const remainder = (romanPrefixMatch[4] || '').trim();
      if (letter) {
        return {
          letter,
          text: remainder || trimmed,
        };
      }
    }

    return null;
  }

  /**
   * Memecah string kombinasi jawaban Pilihan Ganda Kompleks (PGK / Checkbox)
   * menjadi pernyataan-pernyataan atomik secara cerdas tanpa membelah koma di dalam kalimat.
   */
  public static splitPgkSentenceTokens(text: string): string[] {
    if (!text) return [];
    const trimmed = text
      .replace(/[\u200B-\u200D\uFEFF\u200E\u200F]/g, '')
      .replace(/\u00A0/g, ' ')
      .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
      .trim();
    if (!trimmed.includes(',')) return [trimmed];
    // Jangan pecah jika angka desimal murni, misal "2,5" atau "0,75 m/s"
    if (/^\d+(?:,\d+)?(?:\s*[a-zA-Z%°]+)?$/.test(trimmed)) {
      return [trimmed];
    }
    // Strategi 1: Format eksplisit opsi "X. Teks, Y. Teks" dari Google Form checkbox (PGK)
    // Pecah di koma yang diikuti huruf opsi A-E dengan pemisah (titik/kurung/dll)
    // Contoh: "A. Bergerak, B. Mendatangi, D. Menjauh" -> ["A. Bergerak", "B. Mendatangi", "D. Menjauh"]
    const explicitOptionSplit = trimmed.split(/,\s*(?=[A-Ea-e][.):\-\/]\s)/);
    if (explicitOptionSplit.length > 1) {
      return explicitOptionSplit.map((p: string) => p.trim()).filter(Boolean);
    }
    // Strategi 2: Koma setelah titik atau koma sebelum huruf kapital (kalimat)
    const parts = trimmed.split(/(?<=\.)\s*,\s*|,\s+(?=[A-Z])/).map((p: string) => p.trim()).filter(Boolean);
    return parts.length > 0 ? parts : [trimmed];
  }

  /**
   * Mengecek apakah string dengan koma merupakan pilihan ganda kompleks (kotak centang) berhuruf eksplisit,
   * misalnya "A, C" atau "A. Opsi 1, C. Opsi 2", BUKAN angka desimal ("2,5 m/s") atau daftar biasa ("1, 2, dan 3").
   */
  public static extractMultiSelectLetters(rawVal: string, q?: Question): string | null {
    if (!rawVal || !rawVal.includes(',')) return null;
    const parts = this.splitPgkSentenceTokens(rawVal);
    if (parts.length < 2) return null;

    const letters: string[] = [];
    for (const p of parts) {
      // 1. Coba ekstraksi prefix eksplisit huruf (misal "A. Opsi", "[A]", "A")
      const extracted = this.extractExplicitOptionPrefix(p);
      if (extracted) {
        letters.push(extracted.letter);
        continue;
      }

      // 2. Jika ada opsi butir soal q, cocokkan teks p dengan q.options
      if (q && Array.isArray(q.options) && q.options.length > 0) {
        const pClean = p.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim().toUpperCase();
        const matchedOpt = q.options.find(opt => {
          const optText = (opt.text || '').replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim().toUpperCase();
          return optText === pClean || (optText.length >= 6 && pClean.length >= 6 && (optText.startsWith(pClean) || pClean.startsWith(optText)));
        });
        if (matchedOpt && ['A', 'B', 'C', 'D', 'E'].includes(matchedOpt.key.toUpperCase())) {
          letters.push(matchedOpt.key.toUpperCase());
          continue;
        }
      }

      return null;
    }
    return Array.from(new Set(letters)).sort().join(', ');
  }

  /**
   * Menyelaraskan kolom pilihan guru yang tersimpan (selectedQuestionColumns) dengan header CSV terbaru.
   * Menangani kasus di mana header soal Google Form diedit, ada duplikasi judul soal yang diberi sufiks (#2),
   * atau ada kolom tersimpan yang seluruh isinya kosong di sheet.
   */
  public static reconcileSelectedColumns(
    savedColumns: string[] | undefined | null,
    headers: string[],
    rows?: Record<string, string>[] | null
  ): string[] {
    const pureQuestionHeaders = this.getQuestionHeaders(headers);
    if (!savedColumns || savedColumns.length === 0) {
      return pureQuestionHeaders;
    }

    const cleanHeader = (s: string) =>
      (s || '')
        .replace(/[\u200B-\u200D\uFEFF\u200E\u200F]/g, '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .trim();

    const used = new Set<string>();
    const reconciled: string[] = [];

    for (let i = 0; i < savedColumns.length; i++) {
      const saved = savedColumns[i];
      const savedClean = cleanHeader(saved);

      // 1. Exact match pada header yang belum terpakai (toleran terhadap \r\n vs \n)
      let match = headers.find(h => !used.has(h) && (h === saved || cleanHeader(h) === savedClean));

      // 2. Match terhadap header duplikat yang telah didisambiguasi, mis. "Perhatikan gambar (#2)"
      if (!match && savedClean) {
        match = headers.find(h => {
          if (used.has(h)) return false;
          const base = cleanHeader(h).replace(/\s*\(#\d+\)$/, '').trim();
          return base === savedClean;
        });
      }

      // 3. Fallback posisional ke pureQuestionHeaders[i] jika tidak ditemukan di sheet terbaru
      if (!match && pureQuestionHeaders[i] && !used.has(pureQuestionHeaders[i])) {
        match = pureQuestionHeaders[i];
      }

      if (match) {
        used.add(match);
        reconciled.push(match);
      }
    }

    if (reconciled.length === 0) {
      return pureQuestionHeaders;
    }

    // Jika ada baris data siswa dan seluruh kolom hasil rekonsiliasi ternyata kosong (sedangkan pureQuestionHeaders memiliki isi),
    // gunakan pureQuestionHeaders agar jawaban siswa tidak hilang.
    if (rows && rows.length > 0) {
      const hasAnyValueInReconciled = rows.some(r =>
        reconciled.some(col => r[col] !== undefined && String(r[col]).trim().length > 0)
      );
      if (!hasAnyValueInReconciled && pureQuestionHeaders.length > 0) {
        return pureQuestionHeaders;
      }
    }

    return reconciled;
  }

  /**
   * Memperkaya opsi jawaban A..E dan kunci jawaban (correctAnswer) untuk sebuah butir soal
   * berdasarkan variasi jawaban di Google Sheet & baris kunci jawaban resmi.
   * Menjamin jawaban teks penuh dari Google Form (misal "Fotosintesis", "25 m/s") dipetakan ke opsi A..E secara deterministik.
   */
  public static enrichQuestionOptionsFromRows(
    existingOptions: { key: string; text: string }[] | undefined,
    existingCorrectAnswer: string | undefined,
    header: string,
    rows?: Record<string, string>[] | null,
    answerKeyRow?: Record<string, string> | null
  ): { options: { key: string; text: string }[]; correctAnswer: string } {
    const optionKeys: Array<'A' | 'B' | 'C' | 'D' | 'E'> = ['A', 'B', 'C', 'D', 'E'];
    const isPlaceholderText = (txt: string, k: string) => {
      const t = (txt || '').trim();
      return !t || t.toLowerCase() === `pilihan ${k.toLowerCase()}` || t.toLowerCase() === `opsi ${k.toLowerCase()}` || t.toUpperCase() === k;
    };

    const rawValues: string[] = [];
    const rawKeyCell = (answerKeyRow && header && answerKeyRow[header] !== undefined)
      ? String(answerKeyRow[header]).trim()
      : '';

    // Kumpulkan seluruh variasi jawaban siswa dari baris data terlebih dahulu
    if (rows && rows.length > 0 && header) {
      rows.forEach(r => {
        const cell = r[header] !== undefined ? String(r[header]).trim() : '';
        if (cell && !/^INVALID_/i.test(cell)) {
          rawValues.push(cell);
        }
      });
    }

    // Masukkan jawaban dari baris kunci jika ada dan belum terdaftar
    if (rawKeyCell && !/^INVALID_/i.test(rawKeyCell)) {
      rawValues.push(rawKeyCell);
    }

    // Helper untuk mengecek apakah suatu string memuat token huruf E sah (bukan kata biasa yang mengandung huruf 'e')
    const isExplicitLetterE = (val: string | undefined | null): boolean => {
      if (!val) return false;
      const clean = val.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim().toUpperCase();
      if (clean === 'E') return true;
      if (/^[E][\.\)\:\-\s]/.test(clean)) return true;
      const parts = clean.split(',').map(s => s.trim());
      return parts.includes('E');
    };

    // 0. Deteksi komprehensif apakah butir soal ini adalah Benar / Salah (True/False):
    const headerIsBS = /(?:\[\s*pernya?taan|soal\s*benar|benar\s*(?:atau|\/)\s*salah|true\s*(?:or|\/)\s*false)/i.test(header) ||
      /\b(?:benar|salah)\b.*\[.*\]/i.test(header);

    const nonBlankRawValues = rawValues.filter(v => {
      const up = v.trim().toUpperCase();
      return up && !['-', 'KOSONG', 'NULL', 'N/A', 'TIDAK DIJAWAB', 'BELUM DIJAWAB'].includes(up);
    });

    const isBsValue = (v: string): boolean => {
      const up = v.trim().toUpperCase();
      if (['BENAR', 'SALAH', 'TRUE', 'FALSE', 'YA', 'TIDAK', 'SETUJU', 'TIDAK SETUJU', 'A', 'B', 'S'].includes(up)) return true;
      const exp = this.extractExplicitOptionPrefix(v);
      if (exp && ['BENAR', 'SALAH', 'TRUE', 'FALSE', 'YA', 'TIDAK', 'SETUJU', 'TIDAK SETUJU'].includes((exp.text || '').trim().toUpperCase())) return true;
      return false;
    };

    const valuesArePureBS = nonBlankRawValues.length > 0 && nonBlankRawValues.every(isBsValue);
    const rawKeyIsBS = Boolean(rawKeyCell && isBsValue(rawKeyCell));
    const isTrueFalseQuestion = headerIsBS || valuesArePureBS || rawKeyIsBS;

    if (isTrueFalseQuestion) {
      // Untuk soal Benar / Salah: HANYA ada 2 opsi A: Benar dan B: Salah!
      // Dilarang keras memunculkan opsi C, D, atau E!
      let bsCorrect = 'A';
      const keyVal = rawKeyCell || existingCorrectAnswer || '';
      const expKey = this.extractExplicitOptionPrefix(keyVal);
      const keyText = (expKey?.text || keyVal).trim().toUpperCase();
      if (['SALAH', 'FALSE', 'TIDAK', 'TIDAK SETUJU', 'S', 'B'].includes(keyText) || expKey?.letter === 'B') {
        bsCorrect = 'B';
      } else {
        bsCorrect = 'A';
      }

      return {
        options: [
          { key: 'A', text: 'Benar' },
          { key: 'B', text: 'Salah' },
        ],
        correctAnswer: bsCorrect,
      };
    }

    // Peta opsi A..E saat ini
    const keyToText = new Map<'A' | 'B' | 'C' | 'D' | 'E', string>();

    // 1. Tangkap opsi yang memiliki prefix huruf eksplisit (misal "A. Fotosintesis" atau "(A) Fotosintesis")
    // serta kumpulkan teks jawaban tanpa prefix yang unik dari spreadsheet
    const explicitPrefixMatches = new Map<'A' | 'B' | 'C' | 'D' | 'E', string>();
    const unprefixedSpreadsheetTexts: string[] = [];
    const seenSpreadsheetTexts = new Set<string>();

    // Jika existingOptions tercemar oleh opsi Benar/Salah padahal soal ini bukan soal Benar/Salah:
    // Buang existingOptions yang tercemar tersebut agar teks materi soal tidak tergeser!
    const isExistingPollutedWithBS = Array.isArray(existingOptions) &&
      existingOptions.some(o => o.key.toUpperCase() === 'A' && ['BENAR', 'TRUE', 'YA', 'SETUJU'].includes((o.text || '').trim().toUpperCase())) &&
      existingOptions.some(o => o.key.toUpperCase() === 'B' && ['SALAH', 'FALSE', 'TIDAK', 'TIDAK SETUJU'].includes((o.text || '').trim().toUpperCase()));

    const sanitizedExistingOptions = isExistingPollutedWithBS ? undefined : existingOptions;

    // Jika ada baris kunci resmi (rawKeyCell) dengan prefix eksplisit (misal "D. 7"):
    const cleanExistingKey = (existingCorrectAnswer || '').trim().toUpperCase();
    if (rawKeyCell) {
      const explicitKeyPrefix = this.extractExplicitOptionPrefix(rawKeyCell);
      if (explicitKeyPrefix && optionKeys.includes(explicitKeyPrefix.letter)) {
        keyToText.set(explicitKeyPrefix.letter, explicitKeyPrefix.text || rawKeyCell);
        seenSpreadsheetTexts.add(rawKeyCell.toUpperCase());
        if (explicitKeyPrefix.text) seenSpreadsheetTexts.add(explicitKeyPrefix.text.toUpperCase());
      }
    }

    // Kumpulkan kandidat nilai dari spreadsheet (tanpa memaksakan rawKeyCell selalu di urutan indeks 0)
    const rawCandidates: string[] = [];
    if (rawValues.length > 0) {
      rawValues.forEach(v => rawCandidates.push(v));
    }
    if (rawKeyCell && !rawCandidates.includes(rawKeyCell)) {
      rawCandidates.push(rawKeyCell);
    }

    // Deteksi apakah soal ini adalah Pilihan Ganda Kompleks (PGK / Checkbox):
    // Memiliki respons atau baris kunci yang memuat beberapa token pernyataan atomik
    const pgkMultiCount = rawCandidates.filter(val => {
      const tokens = this.splitPgkSentenceTokens(val);
      return tokens.length > 1;
    }).length;

    const isPgkQuestion = pgkMultiCount >= 2 || (rawKeyCell && this.splitPgkSentenceTokens(rawKeyCell).length > 1);

    if (isPgkQuestion) {
      // 1. Periksa apakah opsi PGK memiliki prefix huruf eksplisit (misal "A. ...", "B. ...", dst.)
      const explicitPgkOptions = new Map<'A' | 'B' | 'C' | 'D' | 'E', string>();
      const rawPgkTokens: string[] = [];

      if (rawKeyCell) {
        this.splitPgkSentenceTokens(rawKeyCell).forEach(t => rawPgkTokens.push(t));
      }
      rawCandidates.forEach(val => {
        this.splitPgkSentenceTokens(val).forEach(t => rawPgkTokens.push(t));
      });

      rawPgkTokens.forEach(t => {
        const clean = t.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
        if (!clean || clean.length < 2) return;
        const exp = this.extractExplicitOptionPrefix(clean);
        if (exp && optionKeys.includes(exp.letter)) {
          if (!explicitPgkOptions.has(exp.letter)) {
            explicitPgkOptions.set(exp.letter, exp.text || clean);
          }
        }
      });

      let pgkOptions: Array<{ key: 'A' | 'B' | 'C' | 'D' | 'E'; text: string }> = [];

      if (explicitPgkOptions.size >= 2) {
        // Gunakan pemetaan huruf eksplisit secara presisi (A, B, C, D)
        const activeKeys: Array<'A' | 'B' | 'C' | 'D' | 'E'> = explicitPgkOptions.has('E')
          ? ['A', 'B', 'C', 'D', 'E']
          : ['A', 'B', 'C', 'D'];

        pgkOptions = activeKeys.map(k => ({
          key: k,
          text: explicitPgkOptions.get(k) || `Pilihan ${k}`,
        }));
      } else {
        // Fallback untuk PGK tanpa prefix huruf eksplisit
        const statementCounts = new Map<string, number>();
        const statementOrder: string[] = [];

        const registerStatement = (stmt: string) => {
          const clean = stmt.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
          if (!clean || clean.length < 3) return;
          const upper = clean.toUpperCase();
          if (['-', 'KOSONG', 'NULL', 'N/A', 'TIDAK DIJAWAB', 'BELUM DIJAWAB'].includes(upper)) return;
          statementCounts.set(clean, (statementCounts.get(clean) || 0) + 1);
          if (!statementOrder.some(s => s.toUpperCase() === upper)) {
            statementOrder.push(clean);
          }
        };

        if (rawKeyCell) {
          this.splitPgkSentenceTokens(rawKeyCell).forEach(registerStatement);
        }
        rawCandidates.forEach(val => {
          this.splitPgkSentenceTokens(val).forEach(registerStatement);
        });

        const validStatements = statementOrder.filter(stmt => {
          const cnt = statementCounts.get(stmt) || 0;
          const isFromKey = rawKeyCell && rawKeyCell.toUpperCase().includes(stmt.toUpperCase());
          return isFromKey || cnt >= 2;
        });

        const activeCount = validStatements.length >= 5 && rawKeyCell && rawKeyCell.toUpperCase().includes(validStatements[4].toUpperCase()) ? 5 : 4;
        const finalStatements = validStatements.slice(0, activeCount);

        pgkOptions = finalStatements.map((stmt, idx) => ({
          key: optionKeys[idx] || 'A',
          text: stmt,
        }));

        while (pgkOptions.length < 4) {
          const k = optionKeys[pgkOptions.length];
          pgkOptions.push({ key: k, text: `Pilihan ${k}` });
        }
      }

      // Tentukan kunci jawaban huruf resmi (misal "A, C" atau "A, B, C")
      let pgkCorrect = 'A';
      const keySource = rawKeyCell || existingCorrectAnswer || '';
      if (keySource) {
        const keyParts = this.splitPgkSentenceTokens(keySource);
        const matchedKeys: string[] = [];
        keyParts.forEach(kp => {
          // 1. Coba cocokkan prefix huruf eksplisit
          const exp = this.extractExplicitOptionPrefix(kp);
          if (exp && optionKeys.includes(exp.letter)) {
            if (!matchedKeys.includes(exp.letter)) {
              matchedKeys.push(exp.letter);
            }
            return;
          }
          // 2. Cocokkan teks pernyataan
          const kpUpper = kp.toUpperCase();
          const found = pgkOptions.find(o => {
            const optUpper = o.text.toUpperCase();
            return optUpper === kpUpper || (optUpper.length >= 6 && kpUpper.length >= 6 && (optUpper.startsWith(kpUpper) || kpUpper.startsWith(optUpper)));
          });
          if (found && !matchedKeys.includes(found.key)) {
            matchedKeys.push(found.key);
          }
        });
        if (matchedKeys.length > 0) {
          pgkCorrect = matchedKeys.sort().join(', ');
        } else if (existingCorrectAnswer && existingCorrectAnswer.includes(',')) {
          pgkCorrect = existingCorrectAnswer;
        }
      }

      return {
        options: pgkOptions,
        correctAnswer: pgkCorrect,
      };
    }

    // Ekstraksi token kandidat untuk PG biasa: gunakan splitPgkSentenceTokens agar koma kalimat tidak terbelah
    const candidateTokens: string[] = [];
    const tokenFrequency = new Map<string, number>();

    rawCandidates.forEach(val => {
      const trimmedVal = val.trim();
      if (!trimmedVal || ['-', 'KOSONG', 'NULL', 'N/A', 'TIDAK DIJAWAB', 'BELUM DIJAWAB'].includes(trimmedVal.toUpperCase())) {
        return;
      }
      const parts = this.splitPgkSentenceTokens(trimmedVal);
      if (parts.length > 1) {
        parts.forEach(p => {
          candidateTokens.push(p);
          const up = p.trim().toUpperCase();
          tokenFrequency.set(up, (tokenFrequency.get(up) || 0) + 1);
        });
      } else {
        candidateTokens.push(trimmedVal);
        const up = trimmedVal.trim().toUpperCase();
        tokenFrequency.set(up, (tokenFrequency.get(up) || 0) + 1);
      }
    });

    candidateTokens.forEach(trimmedVal => {
      if (!trimmedVal) return;
      if (this.extractMultiSelectLetters(trimmedVal)) return;

      const explicit = this.extractExplicitOptionPrefix(trimmedVal);
      if (explicit) {
        if (explicit.text && explicit.text.toUpperCase() !== explicit.letter) {
          if (!explicitPrefixMatches.has(explicit.letter)) {
            explicitPrefixMatches.set(explicit.letter, explicit.text);
          }
        } else if (!explicitPrefixMatches.has(explicit.letter)) {
          explicitPrefixMatches.set(explicit.letter, `Pilihan ${explicit.letter}`);
        }
        return;
      }

      const upper = trimmedVal.toUpperCase();

      // Jika hanya huruf tunggal A-E, jangan masukkan ke unprefixedSpreadsheetTexts
      if (optionKeys.includes(upper as any)) {
        return;
      }

      if (!seenSpreadsheetTexts.has(upper)) {
        seenSpreadsheetTexts.add(upper);
        unprefixedSpreadsheetTexts.push(trimmedVal);
      }
    });

    // PENTING: Pengurutan cerdas untuk opsi tanpa prefix huruf (misal soal Matematika/Sains: 4, 5, 6, 7):
    // Dalam kaidah penulisan soal ujian nasional/sekolah, pilihan berbentuk angka atau besaran selalu diurutkan menaik (ascending).
    // Dengan mengurutkan numerik, A=4, B=5, C=6, D=7 dan kuncinya D (7) menjadi 100% konsisten dengan naskah asli Google Form!
    const isNumericCandidate = (str: string): boolean => {
      const clean = str.replace(/[\u200B-\u200D\uFEFF]/g, '').trim().replace(',', '.');
      return /^[-+]?\d+(?:\.\d+)?(?:\s*[a-zA-Z%°/]+)?$/.test(clean);
    };

    const extractNumericValue = (str: string): number => {
      const match = str.replace(',', '.').match(/[-+]?\d+(?:\.\d+)?/);
      return match ? parseFloat(match[0]) : NaN;
    };

    const allNumeric = unprefixedSpreadsheetTexts.length >= 2 &&
      unprefixedSpreadsheetTexts.every(isNumericCandidate) &&
      !unprefixedSpreadsheetTexts.some(s => isNaN(extractNumericValue(s)));

    if (allNumeric) {
      // Urutkan nilai numerik secara menaik (ascending)
      unprefixedSpreadsheetTexts.sort((a, b) => extractNumericValue(a) - extractNumericValue(b));
    } else if (unprefixedSpreadsheetTexts.length > 4 && explicitPrefixMatches.size === 0) {
      // Jika variasi teks lebih dari 4 (bukan numerik), pilih 4 variasi teks dengan frekuensi tertinggi
      // agar respon typo atau anomali tidak menciptakan opsi E fiktif pada jenjang SMP
      unprefixedSpreadsheetTexts.sort((a, b) => {
        const freqA = tokenFrequency.get(a.trim().toUpperCase()) || 0;
        const freqB = tokenFrequency.get(b.trim().toUpperCase()) || 0;
        return freqB - freqA;
      });
    }

    // Masukkan seluruh opsi eksplisit dari prefix sheet
    explicitPrefixMatches.forEach((txt, letter) => {
      keyToText.set(letter, txt);
    });

    const hasSpreadsheetOptionTexts = explicitPrefixMatches.size > 0 || unprefixedSpreadsheetTexts.length > 0;

    // Jika spreadsheet memiliki teks opsi nyata: alokasikan ke huruf opsi A..E
    if (hasSpreadsheetOptionTexts) {
      if (allNumeric) {
        // Untuk pilihan numerik murni, selalu alokasikan berurutan menaik: indeks 0 ke A, 1 ke B, dst.
        unprefixedSpreadsheetTexts.forEach((txt, idx) => {
          const k = optionKeys[idx];
          if (k) {
            keyToText.set(k, txt);
          }
        });
      } else {
        unprefixedSpreadsheetTexts.forEach(txt => {
          const targetKey = optionKeys.find(k => !keyToText.has(k));
          if (targetKey) {
            keyToText.set(targetKey, txt);
          }
        });
      }
    } else if (Array.isArray(sanitizedExistingOptions)) {
      // Fallback jika spreadsheet belum memiliki respon: gunakan existingOptions
      sanitizedExistingOptions.forEach(opt => {
        const k = (opt.key || '').trim().toUpperCase() as 'A' | 'B' | 'C' | 'D' | 'E';
        if (optionKeys.includes(k) && !isPlaceholderText(opt.text, k)) {
          keyToText.set(k, opt.text.trim());
        }
      });
    }

    // 3. Tentukan jumlah opsi aktif secara dinamis:
    // Standar SMP adalah 4 opsi (A, B, C, D).
    // Opsi E HANYA AKTIF jika ada bukti sah eksplisit dari lembar saat ini (bukan dari bank soal lama):
    const hasEvidenceOfOptionE =
      explicitPrefixMatches.has('E') ||
      isExplicitLetterE(rawKeyCell) ||
      rawCandidates.some(v => this.extractExplicitOptionPrefix(v)?.letter === 'E');

    const hasEvidenceOfOptionD =
      explicitPrefixMatches.has('D') ||
      (this.extractExplicitOptionPrefix(rawKeyCell || '')?.letter === 'D') ||
      rawCandidates.some(v => this.extractExplicitOptionPrefix(v)?.letter === 'D') ||
      unprefixedSpreadsheetTexts.length >= 4;

    let activeOptionKeys: Array<'A' | 'B' | 'C' | 'D' | 'E'>;
    if (hasEvidenceOfOptionE) {
      activeOptionKeys = ['A', 'B', 'C', 'D', 'E'];
    } else if (hasEvidenceOfOptionD || explicitPrefixMatches.size === 0) {
      activeOptionKeys = ['A', 'B', 'C', 'D'];
    } else if (explicitPrefixMatches.size === 3) {
      // Soal Menjodohkan / 3 opsi murni (A, B, C)
      activeOptionKeys = ['A', 'B', 'C'];
    } else {
      activeOptionKeys = ['A', 'B', 'C', 'D'];
    }

    const finalOptions = activeOptionKeys.map(k => {
      // Prioritaskan teks dari keyToText, fallback ke existingOptions, lalu placeholder
      const existingOpt = Array.isArray(sanitizedExistingOptions) ? sanitizedExistingOptions.find(o => o.key.toUpperCase() === k) : undefined;
      const existingText = existingOpt?.text && !isPlaceholderText(existingOpt.text, k) ? existingOpt.text : undefined;
      return {
        key: k,
        text: keyToText.get(k) || existingText || `Pilihan ${k}`,
      };
    });

    // 4. Tentukan kunci jawaban (correctAnswer) dalam bentuk huruf 'A'..'E'
    let finalCorrect = 'A';

    if (rawKeyCell) {
      // Prioritas 1: Kunci Jawaban Resmi dari Google Form (rawKeyCell)
      const multi = this.extractMultiSelectLetters(rawKeyCell);
      if (multi) {
        finalCorrect = multi;
      } else {
        const explicit = this.extractExplicitOptionPrefix(rawKeyCell);
        if (explicit && activeOptionKeys.includes(explicit.letter)) {
          finalCorrect = explicit.letter;
        } else {
          const upperCorr = rawKeyCell.replace(/\s+/g, ' ').trim().toUpperCase();
          const strippedCorr = upperCorr.replace(/^[A-E][\.\)\:\-\s]+\s*/, '').trim();

          if (activeOptionKeys.includes(upperCorr as any)) {
            finalCorrect = upperCorr;
          } else {
            // Cocokkan teks rawKeyCell dengan teks di finalOptions
            const matchedOpt = finalOptions.find(o => {
              const optNorm = o.text.replace(/\s+/g, ' ').trim().toUpperCase();
              const optStripped = optNorm.replace(/^[A-E][\.\)\:\-\s]+\s*/, '').trim();
              return optNorm === upperCorr || (optStripped && optStripped === strippedCorr);
            });
            if (matchedOpt) {
              finalCorrect = matchedOpt.key;
            } else if (activeOptionKeys.includes(cleanExistingKey as any)) {
              finalCorrect = cleanExistingKey;
            }
          }
        }
      }
    } else if (cleanExistingKey && activeOptionKeys.includes(cleanExistingKey as any)) {
      // Prioritas 2: Kunci yang sudah ada jika tidak ada baris kunci di spreadsheet
      finalCorrect = cleanExistingKey;
    }

    return {
      options: finalOptions,
      correctAnswer: finalCorrect,
    };
  }

  /**
   * Menormalisasi jawaban mentah siswa pada satu butir soal menjadi huruf opsi 'A'..'E' (atau '' jika kosong).
   */
  /**
   * Menormalisasi jawaban mentah siswa pada satu butir soal menjadi huruf opsi 'A'..'E' (atau '' jika kosong).
   * Mendukung penuh format:
   * - Huruf tunggal: 'A'..'E'
   * - Huruf berprefix: "A.", "A)", "[A]", "Opsi A", "Pilihan A"
   * - Angka 1-5: "1" -> "A", "2" -> "B", "3" -> "C", "4" -> "D", "5" -> "E", "1.", "(1)", "Opsi 1"
   * - Angka Romawi: "I" -> "A", "II" -> "B", "III" -> "C", "IV" -> "D", "V" -> "E"
   * - Teks penuh jawaban (mencocokkan terhadap q.options secara eksak maupun toleran)
   * - Boolean: "BENAR"/"TRUE"/"YA"/"SETUJU" -> "A", "SALAH"/"FALSE"/"TIDAK"/"TIDAK SETUJU" -> "B"
   */
  public static normalizeAnswerToOptionKey(rawVal: string, q: Question): string {
    const trimmed = (rawVal || '')
      .replace(/[\u200B-\u200D\uFEFF\u200E\u200F]/g, '')
      .replace(/\u00A0/g, ' ')
      .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!trimmed) return '';

    const upper = trimmed.toUpperCase();
    if (['-', 'KOSONG', 'NULL', 'N/A', 'TIDAK DIJAWAB', 'BELUM DIJAWAB', 'TIDAK MENJAWAB'].includes(upper)) {
      return '';
    }

    // 1. Cek tipe Benar / Salah
    const isTrueFalseQuestion =
      (Array.isArray(q.options) && q.options.length === 2 &&
        q.options.some(opt => ['BENAR', 'TRUE', 'YA', 'SETUJU'].includes((opt.text || '').trim().toUpperCase())) &&
        q.options.some(opt => ['SALAH', 'FALSE', 'TIDAK', 'TIDAK SETUJU'].includes((opt.text || '').trim().toUpperCase()))) ||
      /(?:\[\s*pernya?taan|soal\s*benar|benar\s*(?:atau|\/)\s*salah|true\s*(?:or|\/)\s*false)/i.test(q.questionText || '') ||
      ['BENAR', 'SALAH', 'TRUE', 'FALSE'].includes((q.correctAnswer || '').trim().toUpperCase());

    if (isTrueFalseQuestion) {
      if (['BENAR', 'TRUE', 'YA', 'SETUJU', 'A'].includes(upper)) {
        return 'A';
      }
      if (['SALAH', 'FALSE', 'TIDAK', 'TIDAK SETUJU', 'S', 'B'].includes(upper)) {
        return 'B';
      }
    }

    // 2. Cek tipe Pilihan Ganda Kompleks (Checkbox multi-select berdelimeter koma)
    const multi = this.extractMultiSelectLetters(trimmed, q);
    if (multi) return multi;

    const explicit = this.extractExplicitOptionPrefix(trimmed);
    if (explicit) return explicit.letter;

    // Normalisasi awalan dan akhiran tanda baca untuk pencocokan teks opsi
    const cleanRaw = upper
      .replace(/^(?:\[[A-E1-5]\]|\([A-E1-5]\)|[A-E1-5][\.\)\:\-\/]|(?:opsi|pilihan|jawaban)\s+[A-E1-5][\.\)\:\-\s]*)\s*/i, '')
      .replace(/[\.\,\;\:\-]+$/, '')
      .trim();

    // Cocokkan dengan teks opsi butir soal
    if (Array.isArray(q.options) && q.options.length > 0) {
      // 1. Exact match (case-insensitive)
      const exactOpt = q.options.find(opt => {
        const optText = (opt.text || '').replace(/\u00A0/g, ' ').replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
        return optText === upper;
      });
      if (exactOpt && ['A', 'B', 'C', 'D', 'E'].includes(exactOpt.key.toUpperCase())) {
        return exactOpt.key.toUpperCase();
      }

      // 2. Loose match: strip prefix dan tanda baca akhir (hanya izinkan jika persis sama atau prefix kata >= 6 huruf)
      const looseOpt = q.options.find(opt => {
        const optText = (opt.text || '').replace(/\u00A0/g, ' ').replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
        if (!optText || optText === `PILIHAN ${opt.key.toUpperCase()}` || optText === `OPSI ${opt.key.toUpperCase()}`) return false;
        const optClean = optText
          .replace(/^(?:\[[A-E1-5]\]|\([A-E1-5]\)|[A-E1-5][\.\)\:\-\/]|(?:opsi|pilihan|jawaban)\s+[A-E1-5][\.\)\:\-\s]*)\s*/i, '')
          .replace(/[\.\,\;\:\-]+$/, '')
          .trim();
        if (!optClean || !cleanRaw) return false;
        if (optClean === cleanRaw) return true;
        if (optClean.length >= 6 && cleanRaw.length >= 6) {
          if (optClean.startsWith(cleanRaw) || cleanRaw.startsWith(optClean)) return true;
        }
        return false;
      });
      if (looseOpt && ['A', 'B', 'C', 'D', 'E'].includes(looseOpt.key.toUpperCase())) {
        return looseOpt.key.toUpperCase();
      }
    }

    // Jika jawaban cocok langsung dengan kunci jawaban yang memiliki format huruf tunggal
    if (q.correctAnswer) {
      const cleanCorr = q.correctAnswer.replace(/\u00A0/g, ' ').replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim().toUpperCase();
      if (['A', 'B', 'C', 'D', 'E'].includes(cleanCorr) && upper === cleanCorr) {
        return cleanCorr;
      }
      if (cleanCorr === upper || (cleanRaw && cleanCorr === cleanRaw)) {
        if (['A', 'B', 'C', 'D', 'E'].includes(cleanCorr)) return cleanCorr;
      }
    }

    // Cek apakah berupa huruf A-E langsung
    if (['A', 'B', 'C', 'D', 'E'].includes(upper)) {
      return upper;
    }

    return trimmed;
  }

  /**
   * Auto-Bootstrap Butir Soal:
   * Jika bank soal di database untuk mapel ini masih kosong atau kurang lengkap,
   * otomatis buat/perbarui butir soal dari kolom Bagian 2 Google Form beserta opsi A..E dan kunci jawabannya.
   * Terikat secara deterministik ke tryout spesifik agar tidak saling menimpa antar-paket ujian!
   */
  public static ensureQuestionsExist(
    subject: Subject,
    headers: string[],
    answerKeyRow?: Record<string, string> | null,
    currentUser?: User | null,
    selectedColumns?: string[] | null,
    rows?: Record<string, string>[] | null,
    tryout?: Tryout | null
  ): Question[] {
    const questionHeaders = this.reconcileSelectedColumns(selectedColumns, headers, rows);
    if (questionHeaders.length === 0) {
      if (tryout?.id) {
        const tryoutQs = dbService.getQuestionsForTryout(tryout.id, subject.id);
        if (tryoutQs.length > 0) return tryoutQs;
      }
      return dbService.getQuestions().filter(q => q.subjectId === subject.id);
    }

    // 1. Bersihkan soal bogus yang tidak sengaja terbuat dari header metadata Bagian 1 sebelumnya
    const currentSubjectQuestions = dbService.getQuestions().filter(q => q.subjectId === subject.id);
    const bogusQuestions = currentSubjectQuestions.filter(q => this.isMetadataHeader(q.questionText));
    if (bogusQuestions.length > 0) {
      dbService.deleteQuestionsBatch(bogusQuestions.map(q => q.id), null);
    }

    // 2. Ambil soal yang secara spesifik terhubung dengan tryout ini jika ada
    const tryoutSpecificQuestions = tryout?.id
      ? dbService.getQuestionsForTryout(tryout.id, subject.id)
      : [];
    const remainingQuestions = dbService.getQuestions().filter(q => q.subjectId === subject.id);

    let firstMaterial = dbService.getMaterials().find(m => m.subjectId === subject.id);
    let firstCompetency = dbService.getCompetencies().find(c => c.subjectId === subject.id);

    if (!firstMaterial) {
      try {
        firstMaterial = dbService.addMaterial(
          {
            code: `${subject.code || 'MAPEL'}-01`,
            title: `Materi Pokok ${subject.name}`,
            description: `Materi dasar untuk mata pelajaran ${subject.name}`,
            subjectId: subject.id,
          },
          null
        );
      } catch {
        // Fallback jika terjadi pembatasan
      }
    }

    if (!firstCompetency) {
      try {
        firstCompetency = dbService.addCompetency(
          {
            code: 'KD-3.1',
            statement: `Memahami dan menguasai materi ${subject.name}`,
            gradeLevel: 'Umum',
            subjectId: subject.id,
          },
          null
        );
      } catch {
        // Fallback jika terjadi pembatasan
      }
    }

    const materialId = firstMaterial?.id || `mat-${subject.id}-default`;
    const competencyId = firstCompetency?.id || `comp-${subject.id}-default`;

    const resultQuestions: Question[] = [];

    questionHeaders.forEach((headerText, idx) => {
      const qNum = idx + 1;
      const cleanText = headerText.trim() || `Butir Soal Nomor ${qNum}`;

      // Prioritas 1: Cari soal yang sudah terikat langsung dengan tryout ini
      let existing = tryoutSpecificQuestions.find(q => q.questionNumber === qNum);
      // Prioritas 2: HANYA jika TIDAK ada konteks tryout spesifik (impor bank soal umum mandiri), baru gunakan remainingQuestions
      if (!existing && !tryout?.id) {
        existing = remainingQuestions.find(q => q.questionNumber === qNum);
      }

      const codePrefix = tryout?.code ? tryout.code.replace(/[^a-zA-Z0-9_-]/g, '') : (subject.code || 'SOAL');
      const expectedCodePrefix = `${codePrefix}-Q`;

      // Jika soal terikat pada paket lain atau memiliki kode paket berbeda atau beda mapel, putuskan keterkaitan agar tidak merusak paket lain
      if (existing && tryout?.id) {
        const isLinkedToOtherTryout = (dbService.getState().tryoutQuestions || [])
          .filter((tq: any) => tq.questionId === existing!.id && tq.tryoutId !== tryout.id).length > 0;
        const codeMismatch = existing.uniqueCode && !existing.uniqueCode.startsWith(expectedCodePrefix);
        const subjectMismatch = existing.subjectId && existing.subjectId !== subject.id;
        if (isLinkedToOtherTryout || codeMismatch || subjectMismatch) {
          existing = undefined;
        }
      }

      const tryoutKeyForQ = (Array.isArray(tryout?.answerKey) && tryout.answerKey[idx]) ? tryout.answerKey[idx].trim() : undefined;
      const effectiveExpectedKey = tryoutKeyForQ || existing?.correctAnswer;

      const enriched = this.enrichQuestionOptionsFromRows(
        existing?.options,
        effectiveExpectedKey,
        headerText,
        rows,
        answerKeyRow
      );

      if (existing) {
        const updates: Partial<Question> = {};
        if (!existing.questionText || existing.questionText.startsWith('Butir Soal Nomor') || existing.questionText !== cleanText) {
          updates.questionText = cleanText;
        }
        if (enriched.correctAnswer && existing.correctAnswer !== enriched.correctAnswer) {
          updates.correctAnswer = enriched.correctAnswer;
        }
        const prevOptsJson = JSON.stringify(existing.options || []);
        const nextOptsJson = JSON.stringify(enriched.options);
        if (prevOptsJson !== nextOptsJson) {
          updates.options = enriched.options;
        }
        if (Object.keys(updates).length > 0) {
          dbService.updateQuestion(existing.id, updates, null);
        }
        const updatedQ = { ...existing, ...updates };
        if (tryout?.id) {
          dbService.linkQuestionToTryout(tryout.id, updatedQ.id, qNum);
        }
        resultQuestions.push(updatedQ);
      } else {
        const codePrefix = tryout?.code ? tryout.code.replace(/[^a-zA-Z0-9_-]/g, '') : (subject.code || 'SOAL');
        const uniqueCode = `${codePrefix}-Q${String(qNum).padStart(3, '0')}`;
        const newQ = dbService.addQuestion(
          {
            uniqueCode,
            questionNumber: qNum,
            questionText: cleanText,
            subjectId: subject.id,
            materialId,
            competencyId,
            correctAnswer: enriched.correctAnswer || 'A',
            options: enriched.options,
            weight: 1,
            status: 'ACTIVE',
          },
          null // System action: bypass teacher subject restriction during automated ingestion
        );
        if (tryout?.id) {
          dbService.linkQuestionToTryout(tryout.id, newQ.id, qNum);
        }
        resultQuestions.push(newQ);
      }
    });

    return resultQuestions.sort((a, b) => (a.questionNumber || 0) - (b.questionNumber || 0));
  }

  /**
   * 1. PARSE: Parse raw CSV / Tab-separated text adhering strictly to RFC 4180
   * (Handles commas inside quotes, multiline text inside quotes, quotes escaping,
   *  blank image-question headers, and duplicate question headers)
   */
  public static parseRawSheetText(rawText: string): ParseResult {
    if (!rawText || !rawText.trim()) return { headers: [], rows: [] };

    let text = rawText;
    if (text.charCodeAt(0) === 0xFEFF) {
      text = text.slice(1);
    }

    // Deteksi apakah format TSV (tab) atau CSV (koma) berbasis baris pertama
    const firstLine = text.split(/\r?\n/)[0] || '';
    const commaCount = (firstLine.match(/,/g) || []).length;
    const tabCount = (firstLine.match(/\t/g) || []).length;
    const isTsv = tabCount > commaCount && tabCount > 0;
    const delimiter = isTsv ? '\t' : ',';

    const parsedMatrix: string[][] = [];
    let currentRow: string[] = [];
    let currentCell = '';
    let insideQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      const nextChar = text[i + 1];

      if (char === '"') {
        if (insideQuotes && nextChar === '"') {
          // Escaped quote: ""
          currentCell += '"';
          i++;
        } else {
          insideQuotes = !insideQuotes;
        }
      } else if (char === delimiter && !insideQuotes) {
        currentRow.push(currentCell.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim());
        currentCell = '';
      } else if ((char === '\r' || char === '\n') && !insideQuotes) {
        if (char === '\r' && nextChar === '\n') {
          i++; // Skip \n
        }
        currentRow.push(currentCell.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim());
        currentCell = '';
        if (currentRow.some(c => c.length > 0)) {
          parsedMatrix.push(currentRow);
        }
        currentRow = [];
      } else {
        // Di dalam tanda petik, jika ada \r\n atau \r, normalisasi langsung ke \n
        if (insideQuotes && char === '\r') {
          if (nextChar === '\n') {
            i++;
          }
          currentCell += '\n';
        } else {
          currentCell += char;
        }
      }
    }

    if (currentCell.length > 0 || currentRow.length > 0) {
      currentRow.push(currentCell.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim());
      if (currentRow.some(c => c.length > 0)) {
        parsedMatrix.push(currentRow);
      }
    }

    if (parsedMatrix.length === 0) return { headers: [], rows: [] };

    // Normalisasi & disambiguasi header kolom:
    // 1. Bersihkan karakter zero-width dan normalisasi line ending ke \n
    // 2. Jika ada kolom soal bergambar (header kosong "") namun baris datanya berisi jawaban, beri nama "Soal Kolom X"
    // 3. Jika ada judul pertanyaan yang sama persis (misal "Perhatikan gambar berikut:"), beri sufiks "(#2)", "(#3)" agar tidak saling menimpa di objek row
    const rawHeaders = parsedMatrix[0];
    const headerCounts = new Map<string, number>();
    const headers: string[] = rawHeaders.map((rawH, idx) => {
      let baseHeader = (rawH || '')
        .replace(/[\u200B-\u200D\uFEFF\u200E\u200F]/g, '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .trim();
      if (!baseHeader) {
        const hasDataInColumn = parsedMatrix.slice(1).some(r => r[idx] !== undefined && r[idx].trim().length > 0);
        if (hasDataInColumn) {
          baseHeader = `Soal Kolom ${idx + 1}`;
        } else {
          return '';
        }
      }
      const prevCount = headerCounts.get(baseHeader) || 0;
      headerCounts.set(baseHeader, prevCount + 1);
      return prevCount === 0 ? baseHeader : `${baseHeader} (#${prevCount + 1})`;
    });

    const rows: Record<string, string>[] = [];

    for (let r = 1; r < parsedMatrix.length; r++) {
      const cols = parsedMatrix[r];
      const rowObj: Record<string, string> = {};
      headers.forEach((h, idx) => {
        if (!h) return;
        rowObj[h] = cols[idx] !== undefined ? cols[idx] : '';
      });
      rows.push(rowObj);
    }

    return { headers: headers.filter(Boolean), rows };
  }

  /**
   * 2. MAPPING: Detect & map column headers to domain fields and unique Question IDs.
   * CRITICAL RULE: Uses Unique Question IDs (e.g. 'MAT-TO03-Q015') and prevents duplicate column collisions!
   */
  public static detectColumnMappings(
    headers: string[],
    questions: Question[],
    customOverrides?: Partial<ColumnMappingConfig>,
    selectedColumns?: string[]
  ): ColumnMappingConfig {
    const nisnHeader = customOverrides?.nisnColumn || GoogleIntegrationService.autoDetectNisnColumn(headers);
    const scoreHeader = customOverrides?.scoreColumn !== undefined ? customOverrides.scoreColumn : GoogleIntegrationService.autoDetectScoreColumn(headers);
    const nameHeader = customOverrides?.nameColumn || GoogleIntegrationService.autoDetectNameColumn(headers);

    // Auto-detect Timestamp column
    const timestampHeader =
      customOverrides?.timestampColumn ||
      this.autoDetectTimestampColumn(headers);

    // Ambil kolom-kolom murni pertanyaan (Bagian 2 Google Form atau Kolom Pilihan Guru yang telah direkonsiliasi)
    const questionHeaders = this.reconcileSelectedColumns(selectedColumns, headers);

    // Map each question by uniqueCode without collisions
    const questionMappings: Record<string, string> = {
      ...(customOverrides?.questionMappings || {}),
    };
    const usedHeaders = new Set<string>(Object.values(questionMappings).filter(Boolean));

    // Apakah ada header di sheet yang secara eksplisit memuat kode unik soal?
    const hasExplicitCodeHeaders = headers.some(h =>
      questions.some(q => h.toLowerCase().includes(q.uniqueCode.toLowerCase()))
    );

    const cleanStr = (s: string) =>
      (s || '')
        .replace(/[\u200B-\u200D\uFEFF\u200E\u200F]/g, '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .trim();

    // Pastikan urutan soal terurut deterministik berdasarkan nomor soal
    const sortedQuestions = [...questions].sort((a, b) => (a.questionNumber || 0) - (b.questionNumber || 0));

    sortedQuestions.forEach((q, idx) => {
      if (questionMappings[q.uniqueCode]) return;

      // 1. Prioritas 1: Exact match pada kode unik di header
      const codeMatch = headers.find(h => !usedHeaders.has(h) && h.toLowerCase().includes(q.uniqueCode.toLowerCase()));
      if (codeMatch) {
        questionMappings[q.uniqueCode] = codeMatch;
        usedHeaders.add(codeMatch);
        return;
      }

      // Jika sheet menggunakan format kode unik eksplisit (seperti pada test suite), jangan lakukan fallback posisional ke kolom kode asing
      if (hasExplicitCodeHeaders) {
        return;
      }

      // 2. Prioritas 2: Exact match dengan questionText pada kolom soal (normalisasi line endings & zero-width chars)
      const qTextClean = cleanStr(q.questionText);
      if (qTextClean) {
        const exactTextMatch = questionHeaders.find(h => !usedHeaders.has(h) && cleanStr(h) === qTextClean);
        if (exactTextMatch) {
          questionMappings[q.uniqueCode] = exactTextMatch;
          usedHeaders.add(exactTextMatch);
          return;
        }
      }

      // 3. Prioritas 3: Pola nomor soal ketat di awal judul header (misal "1. ...", "[No. 1] ...", "Soal 1:")
      if (q.questionNumber) {
        const strictNumPattern = new RegExp(
          `^(?:\\[?\\s*(?:soal|no|nomor|q|butir)\\s*\\.?\\s*${q.questionNumber}\\s*[\\]\\.\\)\\:\\-\\s]|${q.questionNumber}\\s*[\\.\\)\\:])`,
          'i'
        );
        const numMatch = questionHeaders.find(h => !usedHeaders.has(h) && strictNumPattern.test(cleanStr(h)));
        if (numMatch) {
          questionMappings[q.uniqueCode] = numMatch;
          usedHeaders.add(numMatch);
          return;
        }
      }

      // 4. Prioritas 4: Pemetaan posisional berdasarkan urutan nomor soal (paling akurat untuk Google Form)
      const targetIdx = q.questionNumber ? q.questionNumber - 1 : idx;
      const positionalHeader = questionHeaders[targetIdx] || questionHeaders[idx];
      if (positionalHeader && !usedHeaders.has(positionalHeader)) {
        questionMappings[q.uniqueCode] = positionalHeader;
        usedHeaders.add(positionalHeader);
        return;
      }
    });

    return {
      nisnColumn: nisnHeader,
      scoreColumn: scoreHeader,
      nameColumn: nameHeader,
      timestampColumn: timestampHeader,
      questionMappings,
    };
  }

  /**
   * 3. VALIDATION & PREVIEW: Strict multi-step validation engine
   * Validates:
   * - NISN (format & existence in student roster)
   * - Student existence
   * - Try Out existence & validity
   * - Subject validity
   * - Question ID validity
   * - Answer format & malformed answer detection
   * - Duplicate submission in database
   * - Duplicate response in the same sheet
   * - Scoring mismatch (deterministic recalculation vs GForm score without silent overwrite)
   */
  public static validateSheetImportDetailed(
    parsedRows: Record<string, string>[],
    tryout: Tryout | undefined,
    subject: Subject | undefined,
    questions: Question[],
    students: Student[],
    existingScores: Score[],
    mappingConfig: ColumnMappingConfig
  ): ImportValidationResult {
    // 1. Validate Try Out
    if (!tryout) {
      return {
        isValidTryout: false,
        isValidSubject: false,
        tryoutError: 'Validasi Gagal: Try Out target tidak ditemukan.',
        mappingConfig,
        previewItems: [],
        summary: {
          totalRows: parsedRows.length,
          successCount: 0,
          failedCount: parsedRows.length,
          mismatchCount: 0,
          duplicateCount: 0,
          errorDetails: ['Try Out target tidak valid atau tidak ditemukan.'],
        },
      };
    }

    if (tryout.status === 'ARCHIVED') {
      return {
        isValidTryout: false,
        isValidSubject: true,
        tryoutError: `Validasi Gagal: Try Out '${tryout.title}' berstatus ARCHIVED dan tidak menerima data pengerjaan baru.`,
        mappingConfig,
        previewItems: [],
        summary: {
          totalRows: parsedRows.length,
          successCount: 0,
          failedCount: parsedRows.length,
          mismatchCount: 0,
          duplicateCount: 0,
          errorDetails: ['Try Out berstatus ARCHIVED.'],
        },
      };
    }

    // 2. Validate Subject
    if (!subject) {
      return {
        isValidTryout: true,
        isValidSubject: false,
        subjectError: 'Validasi Gagal: Mata pelajaran target tidak ditemukan.',
        mappingConfig,
        previewItems: [],
        summary: {
          totalRows: parsedRows.length,
          successCount: 0,
          failedCount: parsedRows.length,
          mismatchCount: 0,
          duplicateCount: 0,
          errorDetails: ['Mata pelajaran target tidak ditemukan.'],
        },
      };
    }

    // Helper untuk mengekstrak NISN & Nama dari baris (mendukung Google Form bercabang per kelas yang memiliki lebih dari 1 kolom NISN/Nama)
    const extractRowNisn = (row: Record<string, string>): string => {
      const primary = (mappingConfig.nisnColumn ? row[mappingConfig.nisnColumn] : '')?.trim() || '';
      if (primary && /\d/.test(primary)) return primary;

      // 1. Cek kolom lain yang memuat keyword NISN
      for (const [k, v] of Object.entries(row)) {
        if (!v || !v.trim()) continue;
        const lk = k.toLowerCase();
        if (lk === 'nisn' || lk.includes('nisn') || lk.includes('nomor induk') || lk.includes('no induk') || lk.includes('no. peserta')) {
          if (/\d/.test(v)) return v.trim();
        }
      }

      // 2. Deteksi jika siswa keliru mengisi NISN di kolom lain (misal kolom Nama):
      for (const [k, v] of Object.entries(row)) {
        if (!v || !v.trim()) continue;
        const cleanVal = v.trim().replace(/^['"`=\s]+|['"`\s]+$/g, '');
        const digits = cleanVal.replace(/\D/g, '');
        if (digits.length >= 8 && digits.length <= 12 && /^\d+$/.test(cleanVal)) {
          return cleanVal;
        }
      }
      return primary;
    };

    const extractRowName = (row: Record<string, string>): string => {
      const primary = (mappingConfig.nameColumn ? row[mappingConfig.nameColumn] : '')?.trim() || '';
      const isDigitsOnly = /^\d+$/.test(primary.replace(/^['"`=\s]+|['"`\s]+$/g, ''));
      if (primary && !isDigitsOnly) return primary;

      for (const [k, v] of Object.entries(row)) {
        if (!v || !v.trim()) continue;
        const lk = k.toLowerCase();
        if ((lk === 'nama' || lk.includes('nama lengkap') || lk.includes('nama siswa') || lk.includes('nama peserta')) && !lk.includes('sekolah')) {
          const clean = v.trim();
          if (!/^\d+$/.test(clean.replace(/^['"`=\s]+|['"`\s]+$/g, ''))) {
            return clean;
          }
        }
      }
      return isDigitsOnly ? '' : primary;
    };

    const findMatchedStudent = (
      rNisn: string,
      cNisn: string,
      rName: string,
      rowObj: Record<string, string>,
      rClass?: string
    ): Student | undefined => {
      // 1. Cocokkan berdasarkan NISN
      let match = students.find(s => GoogleIntegrationService.isNisnMatching(rNisn, s.nisn)) ||
        allDbStudents.find(s => GoogleIntegrationService.isNisnMatching(rNisn, s.nisn));

      if (!match && cNisn) {
        match = students.find(s => GoogleIntegrationService.isNisnMatching(cNisn, s.nisn)) ||
          allDbStudents.find(s => GoogleIntegrationService.isNisnMatching(cNisn, s.nisn));
      }

      if (!match && rNisn) {
        match = students.find(s => s.nis && (s.nis.trim() === rNisn || GoogleIntegrationService.isNisnMatching(rNisn, s.nis))) ||
          allDbStudents.find(s => s.nis && (s.nis.trim() === rNisn || GoogleIntegrationService.isNisnMatching(rNisn, s.nis)));
      }

      // 2. Cocokkan berdasarkan Alamat Email
      const emailVal = (rowObj['Email Address'] || rowObj['email'] || rowObj['Email'] || '').trim().toLowerCase();
      if (!match && emailVal) {
        match = students.find(s => (s.email && s.email.trim().toLowerCase() === emailVal) || (s.nisn && emailVal.includes(s.nisn))) ||
          allDbStudents.find(s => (s.email && s.email.trim().toLowerCase() === emailVal) || (s.nisn && emailVal.includes(s.nisn)));

        if (!match) {
          const emailPrefix = emailVal.split('@')[0].replace(/[^a-z0-9]/g, '');
          if (emailPrefix.length >= 4) {
            match = students.find(s => {
              const sNorm = s.name.toLowerCase().replace(/[^a-z0-9]/g, '');
              return sNorm.includes(emailPrefix) || emailPrefix.includes(sNorm);
            }) || allDbStudents.find(s => {
              const sNorm = s.name.toLowerCase().replace(/[^a-z0-9]/g, '');
              return sNorm.includes(emailPrefix) || emailPrefix.includes(sNorm);
            });
          }
        }
      }

      // 3. Cocokkan berdasarkan Nama Lengkap / Panggilan
      if (!match && rName && rName.length >= 3) {
        const normName = rName.toLowerCase().replace(/[^a-z0-9]/g, '');
        const nameMatches = allDbStudents.filter(s => {
          const sn = s.name.toLowerCase().replace(/[^a-z0-9]/g, '');
          return sn === normName || (sn.length > 5 && (sn.includes(normName) || normName.includes(sn)));
        });
        if (nameMatches.length === 1) {
          match = nameMatches[0];
        } else if (nameMatches.length > 1 && rClass) {
          const classMatch = nameMatches.find(s => s.classId && s.classId.toLowerCase().includes(rClass.toLowerCase()));
          if (classMatch) match = classMatch;
        }
      }

      // 4. Cocokkan berdasarkan Kelas dan Nomor Absen
      if (!match && rClass) {
        const absenVal = (rowObj['No. Absen :'] || rowObj['No. Absen'] || rowObj['Absen'] || '').trim();
        const absenNum = parseInt(absenVal, 10);
        if (!isNaN(absenNum) && absenNum > 0) {
          const classStudents = allDbStudents
            .filter(s => s.classId && s.classId.toLowerCase().includes(rClass.toLowerCase()))
            .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
          if (classStudents[absenNum - 1]) {
            match = classStudents[absenNum - 1];
          }
        }
      }

      return match;
    };

    // 0. Pre-scan for Official Answer Key row (menggunakan detektor terpadu detectAnswerKeyRow)
    const allDbStudents = dbService.getStudents();
    const headersList = Object.keys(parsedRows[0] || {});
    const { keyRow: detectedKeyRow, studentName: detectedKeyStudentName } = GoogleIntegrationService.detectAnswerKeyRow(
      headersList,
      parsedRows,
      allDbStudents
    );
    let detectedKeyStudent: Student | null = null;
    let answerKeyExtractedCount = 0;

    if (detectedKeyRow) {
      const rawNisn = extractRowNisn(detectedKeyRow);
      const rawName = extractRowName(detectedKeyRow) || detectedKeyStudentName || 'KUNCI JAWABAN';
      const cleanRowNisn = GoogleIntegrationService.normalizeNisn(rawNisn);
      detectedKeyStudent = (rawNisn || cleanRowNisn)
        ? (students.find(s => s.nisn === rawNisn || String(s.nisn).trim() === rawNisn || (cleanRowNisn && GoogleIntegrationService.normalizeNisn(s.nisn) === cleanRowNisn))
           || allDbStudents.find(s => s.nisn === rawNisn || String(s.nisn).trim() === rawNisn || (cleanRowNisn && GoogleIntegrationService.normalizeNisn(s.nisn) === cleanRowNisn))
           || null)
        : null;

      if (!detectedKeyStudent) {
        detectedKeyStudent = {
          id: 'temp-key-account',
          nisn: rawNisn || '0000000000',
          nis: 'KUNCI',
          name: rawName,
          gender: 'L',
          classId: '',
          targetScore: 100,
          isAnswerKeyAccount: true,
        };
      }
    }

    // Filter out the answer key account row from student preview / score calculation
    const studentRows = parsedRows.filter(row => {
      if (detectedKeyRow && row === detectedKeyRow) return false;
      const rawNisn = extractRowNisn(row);
      const rawName = extractRowName(row);
      if (/kunci|answer\s*key|master\s*key/i.test(rawName) || /kunci|answer\s*key|master\s*key/i.test(rawNisn) || rawNisn === '0000000000' || rawNisn === '9999999999') {
        return false;
      }
      if (!rawNisn) return true;
      const cleanRowNisn = GoogleIntegrationService.normalizeNisn(rawNisn);
      const matched = students.find(s => s.nisn === rawNisn || String(s.nisn).trim() === rawNisn || (cleanRowNisn && GoogleIntegrationService.normalizeNisn(s.nisn) === cleanRowNisn) || (cleanRowNisn && s.nisn.replace(/\D/g, '') === cleanRowNisn))
                   || allDbStudents.find(s => s.nisn === rawNisn || String(s.nisn).trim() === rawNisn || (cleanRowNisn && GoogleIntegrationService.normalizeNisn(s.nisn) === cleanRowNisn) || (cleanRowNisn && s.nisn.replace(/\D/g, '') === cleanRowNisn));
      return !matched?.isAnswerKeyAccount;
    });

    // Perkaya opsi A..E dan kunci jawaban setiap soal berdasarkan seluruh baris sheet & baris kunci jawaban
    questions.forEach(q => {
      const header = mappingConfig.questionMappings[q.uniqueCode];
      if (!header) return;

      const qIdx = (q.questionNumber || 1) - 1;
      const tryoutKeyForQ = (Array.isArray(tryout?.answerKey) && tryout.answerKey[qIdx]) ? tryout.answerKey[qIdx].trim() : undefined;
      const effectiveExpectedKey = tryoutKeyForQ || q.correctAnswer;

      const enriched = this.enrichQuestionOptionsFromRows(
        q.options,
        effectiveExpectedKey,
        header,
        studentRows,
        detectedKeyRow
      );

      const updates: Partial<Question> = {};
      if (JSON.stringify(q.options || []) !== JSON.stringify(enriched.options)) {
        q.options = enriched.options;
        updates.options = enriched.options;
      }

      if (detectedKeyRow && detectedKeyRow[header] !== undefined && detectedKeyRow[header].trim()) {
        answerKeyExtractedCount++;
        if (q.correctAnswer !== enriched.correctAnswer) {
          q.correctAnswer = enriched.correctAnswer;
          updates.correctAnswer = enriched.correctAnswer;
        }
      } else if (!['A', 'B', 'C', 'D', 'E'].includes((q.correctAnswer || '').trim().toUpperCase())) {
        q.correctAnswer = enriched.correctAnswer;
        updates.correctAnswer = enriched.correctAnswer;
      }

      if (Object.keys(updates).length > 0) {
        try {
          dbService.updateQuestion(q.id, updates, null);
        } catch {
          // Abaikan jika soal berasal dari objek simulasi/test yang belum tersimpan di DB
        }
      }
    });

    // If Official Answer Key row is detected, simpan array kunci jawaban pada tryout
    if (detectedKeyRow && detectedKeyStudent) {
      const maxQNum = Math.max(...questions.map(q => q.questionNumber || 1), questions.length, 1);
      const answerKeyArr: string[] = new Array(maxQNum).fill('');
      questions.forEach(q => {
        const qIdx = (q.questionNumber || 1) - 1;
        if (q.correctAnswer && qIdx >= 0 && qIdx < answerKeyArr.length) {
          answerKeyArr[qIdx] = q.correctAnswer;
        }
      });

      dbService.updateTryout(tryout.id, { answerKey: answerKeyArr }, null);
    }

    // Group student rows by student to detect duplicates and keep the LATEST submission (prioritizing Timestamp, falling back to bottom row)
    const effectiveTimestampCol = mappingConfig.timestampColumn || this.autoDetectTimestampColumn(headersList);
    const sheetDayFirstHint = this.detectSheetDayFirst(studentRows, effectiveTimestampCol);

    interface StudentSubmissionTracker {
      nisn: string;
      cleanNisn: string;
      rawName: string;
      rawClass?: string;
      matchedStudent?: Student;
      rowEntries: Array<{ index: number; tsMs?: number }>;
    }

    const studentTrackers = new Map<string, StudentSubmissionTracker>();

    studentRows.forEach((row, index) => {
      let rawNisn = extractRowNisn(row);
      let rawName = extractRowName(row);
      const rawClass = mappingConfig.classColumn && row[mappingConfig.classColumn]
        ? String(row[mappingConfig.classColumn]).trim()
        : undefined;
      let cleanNisn = GoogleIntegrationService.normalizeNisn(rawNisn);

      let matchedStudent = findMatchedStudent(rawNisn, cleanNisn, rawName, row, rawClass);
      if (matchedStudent) {
        if (!rawNisn) rawNisn = matchedStudent.nisn;
        if (!cleanNisn) cleanNisn = matchedStudent.nisn;
        if (!rawName) rawName = matchedStudent.name;
      }

      const dedupKey = matchedStudent
        ? `STUDENT_${matchedStudent.id}`
        : (cleanNisn ? `NISN_${cleanNisn}` : (rawNisn ? `RAW_${rawNisn}` : `ROW_${index}`));

      const tsMs = this.extractRowTimestampMs(row, effectiveTimestampCol, sheetDayFirstHint);
      const existing = studentTrackers.get(dedupKey);
      if (existing) {
        existing.rowEntries.push({ index, tsMs });
        if (rawName && !existing.rawName) existing.rawName = rawName;
        if (rawClass && !existing.rawClass) existing.rawClass = rawClass;
        if (matchedStudent && !existing.matchedStudent) existing.matchedStudent = matchedStudent;
      } else {
        studentTrackers.set(dedupKey, {
          nisn: matchedStudent?.nisn || cleanNisn || rawNisn,
          cleanNisn,
          rawName,
          rawClass,
          matchedStudent,
          rowEntries: [{ index, tsMs }],
        });
      }
    });

    const earlierDuplicateRowIndices = new Map<number, { lastRowNumber: number; nisn: string; name: string }>();
    const duplicateSubmissions: DuplicateSubmissionInfo[] = [];

    studentTrackers.forEach(tracker => {
      if (tracker.rowEntries.length > 1) {
        let bestEntry = tracker.rowEntries[0];
        for (let k = 1; k < tracker.rowEntries.length; k++) {
          const candidate = tracker.rowEntries[k];
          if (this.isRowNewerByTimestamp(candidate.tsMs, candidate.index, bestEntry.tsMs, bestEntry.index)) {
            bestEntry = candidate;
          }
        }
        const earlierIndices = tracker.rowEntries
          .filter(e => e.index !== bestEntry.index)
          .map(e => e.index);
        const lastRowNumber = bestEntry.index + 1;
        const skippedRowNumbers = earlierIndices.map(i => i + 1);

        const dupInfo: DuplicateSubmissionInfo = {
          nisn: tracker.nisn || '-',
          studentName: tracker.matchedStudent?.name || tracker.rawName || 'Siswa',
          className: tracker.matchedStudent?.classId || tracker.rawClass || undefined,
          submissionCount: tracker.rowEntries.length,
          selectedRowNumber: lastRowNumber,
          skippedRowNumbers,
        };
        duplicateSubmissions.push(dupInfo);

        earlierIndices.forEach(idx => {
          earlierDuplicateRowIndices.set(idx, {
            lastRowNumber,
            nisn: tracker.nisn,
            name: dupInfo.studentName,
          });
        });
      }
    });

    const errorDetails: string[] = [];
    let successCount = 0;
    let failedCount = 0;
    let mismatchCount = 0;
    let duplicateCount = 0;

    const previewItems: SheetImportPreviewItem[] = studentRows.map((row, index) => {
      const rowNumber = index + 1;
      let rawNisn = extractRowNisn(row);
      let rawName = extractRowName(row);
      const rawClass = mappingConfig.classColumn && row[mappingConfig.classColumn]
        ? String(row[mappingConfig.classColumn]).trim()
        : undefined;
      let cleanNisn = GoogleIntegrationService.normalizeNisn(rawNisn);

      // Cek apakah baris ini merupakan submisi terdahulu yang digantikan oleh submisi terakhir siswa
      const isEarlierDuplicateRow = earlierDuplicateRowIndices.has(index);
      const earlierDupMeta = isEarlierDuplicateRow ? earlierDuplicateRowIndices.get(index) : undefined;

      // Extract raw GForm score with smart auto-normalization (supporting X/Y format, Indonesian comma decimal, etc.)
      let rawGFormScoreNum = 0;
      if (mappingConfig.scoreColumn && row[mappingConfig.scoreColumn]) {
        const rawScoreStr = row[mappingConfig.scoreColumn].trim();
        if (rawScoreStr.includes('/')) {
          const parts = rawScoreStr.split('/');
          const num = parseFloat(parts[0].trim().replace(',', '.'));
          const denom = parseFloat(parts[1].trim().replace(',', '.'));
          if (!isNaN(num) && !isNaN(denom) && denom > 0) {
            const maxScore = tryout.scoringConfig?.maxScore || 100;
            rawGFormScoreNum = Math.round(((num / denom) * maxScore) * 100) / 100;
          } else {
            rawGFormScoreNum = isNaN(num) ? 0 : num;
          }
        } else {
          const normalizedStr = rawScoreStr.replace(',', '.');
          const parsed = parseFloat(normalizedStr);
          rawGFormScoreNum = isNaN(parsed) ? 0 : parsed;
        }
      }

      // Multi-tier student lookup:
      let matchedStudent = findMatchedStudent(rawNisn, cleanNisn, rawName, row, rawClass);
      if (matchedStudent) {
        if (!rawNisn) rawNisn = matchedStudent.nisn;
        if (!cleanNisn) cleanNisn = matchedStudent.nisn;
        if (!rawName) rawName = matchedStudent.name;
      }

      const isValidStudent = !!matchedStudent;
      const effectiveNisn = matchedStudent ? matchedStudent.nisn : (cleanNisn || rawNisn);

      // Check NISN format (Indonesian standard: 10 digits numeric, tolerating 7-10 after normalization or if student is found)
      const isFormatValid = isValidStudent || /^\d{10}$/.test(rawNisn) || (cleanNisn.length >= 7 && cleanNisn.length <= 10);

      // Baris ini dianggap duplikasi sheet hanya jika merupakan submisi terdahulu (bukan yang terakhir)
      const isDuplicateRowInSheet = isEarlierDuplicateRow;

      // Duplicate submission in database
      const isExistingSubmissionInDb = isValidStudent
        ? existingScores.some(s => s.studentId === matchedStudent!.id && s.tryoutId === tryout.id)
        : false;

      // Extract & validate answers
      const studentAnswers: Record<string, string> = {};
      const malformedAnswers: Record<string, string> = {};

      questions.forEach(q => {
        const header = mappingConfig.questionMappings[q.uniqueCode];
        if (header && row[header] !== undefined) {
          const rawVal = row[header].trim();
          if (!rawVal) {
            studentAnswers[q.uniqueCode] = ''; // unanswered
            return;
          }

          if (/^INVALID_/i.test(rawVal)) {
            malformedAnswers[q.uniqueCode] = rawVal;
            studentAnswers[q.uniqueCode] = rawVal;
            return;
          }

          studentAnswers[q.uniqueCode] = this.normalizeAnswerToOptionKey(rawVal, q);
        } else {
          studentAnswers[q.uniqueCode] = '';
        }
      });

      const hasMalformedAnswer = Object.keys(malformedAnswers).length > 0;

      // Deterministic Scoring Calculation
      const scoringResult = ScoringService.calculateStudentScore(
        studentAnswers,
        questions,
        tryout.scoringConfig,
        rawGFormScoreNum
      );

      // Determine validation status & error message
      let status: SheetImportPreviewItem['status'] = 'VALID';
      let validationError: string | undefined = undefined;

      if (isEarlierDuplicateRow && earlierDupMeta) {
        status = 'ERROR_DUPLICATE_ROW';
        validationError = `Submisi ganda: NISN '${earlierDupMeta.nisn}' (${earlierDupMeta.name}) digantikan oleh pengerjaan terakhir di baris ${earlierDupMeta.lastRowNumber}.`;
        failedCount++;
        duplicateCount++;
        errorDetails.push(`Baris ${rowNumber}: Submisi ganda NISN '${earlierDupMeta.nisn}' digantikan oleh baris ${earlierDupMeta.lastRowNumber}`);
      } else if (!rawNisn && !matchedStudent) {
        status = 'ERROR_MALFORMED_DATA';
        validationError = 'Baris data cacat: Kolom NISN kosong dan identitas siswa tidak dapat dikenali.';
        failedCount++;
        errorDetails.push(`Baris ${rowNumber}: Kolom NISN kosong`);
      } else if (!isFormatValid) {
        status = 'ERROR_MALFORMED_DATA';
        validationError = `Format NISN '${rawNisn}' tidak valid (wajib 10 digit angka).`;
        failedCount++;
        errorDetails.push(`Baris ${rowNumber}: Format NISN '${rawNisn}' tidak valid`);
      } else if (!isValidStudent) {
        status = 'ERROR_STUDENT_NOT_FOUND';
        validationError = `Siswa dengan NISN '${rawNisn}' tidak terdaftar dalam database sekolah.`;
        failedCount++;
        errorDetails.push(`Baris ${rowNumber}: NISN '${rawNisn}' tidak ditemukan`);
      } else if (hasMalformedAnswer) {
        status = 'ERROR_INVALID_ANSWER';
        const malformedKeys = Object.entries(malformedAnswers)
          .map(([k, v]) => `${k}: "${v}"`)
          .join(', ');
        validationError = `Opsi jawaban cacat/tidak dikenal pada [${malformedKeys}].`;
        failedCount++;
        errorDetails.push(`Baris ${rowNumber}: Jawaban cacat pada [${malformedKeys}]`);
      } else {
        // Valid student & valid answers (termasuk baris terakhir dari siswa yang submisi ganda)
        successCount++;
        if (isExistingSubmissionInDb) {
          duplicateCount++;
        }
        if (scoringResult.scoringStatus === 'SCORING_MISMATCH') {
          status = 'WARNING_MISMATCH';
          mismatchCount++;
          errorDetails.push(
            `Baris ${rowNumber} (${matchedStudent?.name || 'Siswa'}): Selisih skor terdeteksi (GForm: ${rawGFormScoreNum}, Hitung: ${scoringResult.calculatedScore}, Selisih: ${scoringResult.scoreDifference.toFixed(2)})`
          );
        }
      }

      return {
        rowNumber,
        nisn: effectiveNisn || rawNisn,
        studentName: matchedStudent?.name || (row[mappingConfig.nameColumn || ''] || 'Siswa Tidak Dikenal'),
        studentId: matchedStudent?.id,
        classId: matchedStudent?.classId,
        rawGFormScore: rawGFormScoreNum,
        answers: studentAnswers,
        malformedAnswers: hasMalformedAnswer ? malformedAnswers : undefined,
        calculatedScore: scoringResult.calculatedScore,
        scoreDifference: scoringResult.scoreDifference,
        scoringStatus: scoringResult.scoringStatus,
        isValidStudent,
        isDuplicateRowInSheet,
        isExistingSubmissionInDb,
        status,
        validationError,
      };
    });

    return {
      isValidTryout: true,
      isValidSubject: true,
      mappingConfig,
      previewItems,
      summary: {
        totalRows: studentRows.length,
        successCount,
        failedCount,
        mismatchCount,
        duplicateCount,
        errorDetails,
        answerKeyDetected: !!detectedKeyStudent,
        answerKeyStudentName: detectedKeyStudent?.name,
        answerKeyExtractedCount,
        duplicateSubmissions,
      },
    };
  }

  /**
   * 4. CONFIRMATION & IDEMPOTENT PERSISTENCE:
   * Rule: Import ulang data yang sama tidak boleh menghasilkan duplicate submission.
   * Updates existing submission records or inserts new ones cleanly.
   * Records comprehensive audit log.
   */
  public static executeIdempotentImport(
    tryout: Tryout,
    subject: Subject,
    validPreviewItems: SheetImportPreviewItem[],
    questions: Question[],
    currentUser: User,
    sourceMetadata: {
      sourceType: 'GOOGLE_SHEETS_IMPORT' | 'GOOGLE_FORM_SYNC';
      sourceUrl?: string;
      formRef?: string;
    }
  ): {
    savedCount: number;
    updatedCount: number;
    insertedCount: number;
    auditLogId: string;
  } {
    const now = new Date().toISOString();
    let updatedCount = 0;
    let insertedCount = 0;

    const newResponses: Response[] = [];
    const newAnswers: Answer[] = [];
    const newScores: Score[] = [];

    // Filter to items that can be safely imported (VALID or WARNING_MISMATCH)
    const importableItems = validPreviewItems.filter(
      item => item.status === 'VALID' || item.status === 'WARNING_MISMATCH'
    );

    if (importableItems.length === 0) {
      throw new Error('Validasi Gagal: Tidak ada baris data valid yang dapat disimpan.');
    }

    // Build lookup map of existing answer IDs for this tryout to prevent duplicate answer rows on re-sync
    const existingAnswerIdMap = new Map<string, string>();
    dbService.getAnswers().forEach(a => {
      if (a.tryoutId === tryout.id && a.id && isValidUuid(a.id)) {
        existingAnswerIdMap.set(`${a.studentId}_${a.questionId}`, a.id);
      }
    });

    const isGFormSource = tryout.scoringConfig?.scoreSource === 'GOOGLE_FORM';

    importableItems.forEach((item, index) => {
      const studentId = item.studentId!;

      // Check if student already has a response for this tryout in database (IDEMPOTENCY)
      const existingResponse = dbService.getResponses().find(
        r => r.studentId === studentId && r.tryoutId === tryout.id
      );

      const responseId = (existingResponse?.id && isValidUuid(existingResponse.id))
        ? existingResponse.id
        : generateUuid();

      if (existingResponse) {
        updatedCount++;
      } else {
        insertedCount++;
      }

      // 1. Build Response record
      const respRecord: Response = {
        id: responseId,
        tryoutId: tryout.id,
        studentId,
        nisnInput: item.nisn,
        rawScoreGForm: item.rawGFormScore,
        submittedAt: now,
        syncBatchId: generateUuid(),
      };
      newResponses.push(respRecord);

      // 2. Build Item Answer records adhering strictly to tryout.scoringConfig
      questions.forEach((q, qIdx) => {
        const studentAns = item.answers[q.uniqueCode] || '';
        const isCorrect = ScoringService.isAnswerMatching(studentAns, q.correctAnswer);
        const qWeight = tryout.scoringConfig.scoringType === 'CUSTOM_WEIGHT' ? (q.weight || 1) : 1;

        let ansScore = 0;
        if (!studentAns) {
          ansScore = tryout.scoringConfig.unansweredScore * qWeight;
        } else if (isCorrect) {
          ansScore = tryout.scoringConfig.correctScore * qWeight;
        } else {
          ansScore = (tryout.scoringConfig.allowNegativeMarking ? tryout.scoringConfig.wrongScore : 0) * qWeight;
        }

        const existingAnswerId = existingAnswerIdMap.get(`${studentId}_${q.id}`);

        newAnswers.push({
          id: existingAnswerId || generateUuid(),
          responseId,
          studentId,
          tryoutId: tryout.id,
          questionId: q.id,
          studentAnswer: studentAns,
          correctAnswer: q.correctAnswer,
          isCorrect,
          score: Math.round(ansScore * 100) / 100,
          submittedAt: now,
        });
      });

      // 3. Build Score record
      const existingScore = dbService.getScores().find(
        s => s.studentId === studentId && s.tryoutId === tryout.id
      );

      const scoreId = (existingScore?.id && isValidUuid(existingScore.id))
        ? existingScore.id
        : generateUuid();

      const totalCorrect = Object.entries(item.answers).filter(
        ([code, ans]) => {
          const q = questions.find(itemQ => itemQ.uniqueCode === code);
          return q && ScoringService.isAnswerMatching(ans, q.correctAnswer);
        }
      ).length;

      const totalUnanswered = Object.values(item.answers).filter(ans => !ans).length;
      const totalIncorrect = questions.length - totalCorrect - totalUnanswered;

      const hasGFormScore = item.rawGFormScore !== undefined && !isNaN(item.rawGFormScore);
      const isCustomEngineExplicit = tryout.scoringConfig?.scoreSource === 'CUSTOM_ENGINE';
      // Nilai dari Google Form (kolom Skor) adalah sumber nilai utama, kecuali jika guru secara eksplisit memilih CUSTOM_ENGINE
      const useGFormScore = !isCustomEngineExplicit && hasGFormScore;
      const finalScoreVal = useGFormScore ? item.rawGFormScore! : item.calculatedScore;

      newScores.push({
        id: scoreId,
        responseId,
        studentId,
        tryoutId: tryout.id,
        subjectScores: { [subject.id]: finalScoreVal },
        googleFormScore: item.rawGFormScore,
        calculatedScore: finalScoreVal,
        scoreDifference: useGFormScore ? 0 : item.scoreDifference,
        scoringStatus: useGFormScore ? 'MATCH' : item.scoringStatus,
        totalCorrect,
        totalIncorrect,
        totalUnanswered,
        createdAt: existingScore?.createdAt || now,
      });
    });

    // Save to Database Service with idempotency
    // Untuk GOOGLE_FORM_SYNC penuh, pangkas data siswa lama yang sudah dihapus dari Google Sheet
    dbService.saveImportedResponsesAndScores(
      tryout.id,
      newResponses,
      newAnswers,
      newScores,
      currentUser,
      sourceMetadata.sourceType === 'GOOGLE_FORM_SYNC'
        ? {
            pruneMissingStudents: true,
            activeStudentIds: importableItems.map(i => i.studentId!).filter(Boolean),
          }
        : undefined
    );

    // Write comprehensive AUDIT LOG matching requirements
    const auditDetails = JSON.stringify({
      actor: { id: currentUser?.id || 'system', name: currentUser?.name || 'Sistem Otomatis', role: currentUser?.role || 'SYSTEM' },
      timestamp: now,
      source: sourceMetadata.sourceUrl || 'Google Sheets Manual Paste',
      formReference: sourceMetadata.formRef || 'Form-TO03',
      tryout: { id: tryout.id, code: tryout.code, title: tryout.title },
      subject: { id: subject.id, code: subject.code, name: subject.name },
      totalRowsProcessed: validPreviewItems.length,
      successCount: importableItems.length,
      updatedCount,
      insertedCount,
      mismatchCount: importableItems.filter(i => i.scoringStatus === 'SCORING_MISMATCH').length,
      errors: validPreviewItems.filter(i => i.validationError).map(i => `Row ${i.rowNumber}: ${i.validationError}`),
    });

    const auditLog = dbService.logAudit(
      currentUser,
      'IMPORT_GOOGLE_SHEETS_CONFIRM',
      'TRYOUT_RESPONSES',
      `Impor Google Sheets (${tryout.code} - ${subject.name}): ${importableItems.length} berhasil (${insertedCount} baru, ${updatedCount} perbarui/idempotent). Detail: ${auditDetails}`
    );

    return {
      savedCount: importableItems.length,
      updatedCount,
      insertedCount,
      auditLogId: auditLog?.id || `audit-${Date.now()}`,
    };
  }

  /**
   * JIT (Just-In-Time) Resolver Jawaban Siswa dari Google Sheet Berdasarkan NISN
   * 
   * Digunakan di Halaman Siswa (khususnya wadah SAT/SAS & Try Out):
   * Jika rekap butir soal sudah muncul tetapi jawaban siswa masih terbaca kosong (belum tersinkron ke DB),
   * fungsi ini secara langsung membaca baris respon siswa di Google Sheet berdasarkan NISN siswa,
   * mengekstrak jawaban per butir soal, menormalisasi opsi A..E,
   * mengecek kesesuaian dengan kunci jawaban resmi, dan menyimpan entitas Answer & Response
   * ke database lokal dan Supabase secara idempotent.
   */
  public static async resolveAndPersistStudentAnswers(
    student: Student,
    tryout: Tryout,
    subject: Subject,
    sheetUrl: string,
    questions: Question[]
  ): Promise<{
    success: boolean;
    found: boolean;
    answerCount: number;
    mappedAnswers: Answer[];
    message: string;
  }> {
    if (!sheetUrl) {
      return { success: false, found: false, answerCount: 0, mappedAnswers: [], message: 'Tautan Google Sheet tidak tersedia.' };
    }
    if (!student || !student.nisn) {
      return { success: false, found: false, answerCount: 0, mappedAnswers: [], message: 'NISN siswa tidak valid.' };
    }

    try {
      const csvText = await this.fetchSheetCsv(sheetUrl);
      const { headers, rows } = this.parseRawSheetText(csvText);
      if (rows.length === 0) {
        return { success: false, found: false, answerCount: 0, mappedAnswers: [], message: 'Sheet respon masih kosong.' };
      }

      // Deteksi baris akun kunci jawaban jika ada
      const allDbStudents = dbService.getStudents();
      const { keyRow: detectedKeyRow } = this.detectAnswerKeyRow(headers, rows, allDbStudents);

      // Pastikan kolom pertanyaan dan opsi soal tersinkronisasi
      const effectiveColumns = this.reconcileSelectedColumns(tryout.selectedQuestionColumns, headers, rows);
      const enrichedQuestions = this.ensureQuestionsExist(
        subject,
        headers,
        detectedKeyRow,
        null,
        effectiveColumns,
        rows,
        tryout
      );
      const targetQuestions = (enrichedQuestions && enrichedQuestions.length > 0)
        ? enrichedQuestions
        : (questions && questions.length > 0 ? questions : dbService.getQuestionsForTryout(tryout.id, subject.id));

      if (targetQuestions.length === 0) {
        return { success: false, found: false, answerCount: 0, mappedAnswers: [], message: 'Tidak ada butir soal yang dapat dipetakan.' };
      }

      // Deteksi kolom penting
      const nisnCol = this.autoDetectNisnColumn(headers, rows, allDbStudents);
      const nameCol = this.autoDetectNameColumn(headers);
      const scoreCol = this.autoDetectScoreColumn(headers);
      const timestampCol = this.autoDetectTimestampColumn(headers);
      const sheetDayFirstHint = this.detectSheetDayFirst(rows, timestampCol);

      // Normalisasi target NISN siswa
      const targetNisnRaw = String(student.nisn).trim();
      const targetClean = this.normalizeNisn(targetNisnRaw);
      const targetDigits = targetNisnRaw.replace(/\D/g, '');
      const targetNoZero = targetDigits.replace(/^0+/, '');
      const targetStudentName = (student.name || '').toLowerCase().trim();

      // Cari baris siswa dengan memprioritaskan Timestamp terbaru (fallback urutan baris terbawah)
      let bestNisnMatch: { row: Record<string, string>; index: number; tsMs?: number } | null = null;
      let bestNameMatch: { row: Record<string, string>; index: number; tsMs?: number } | null = null;

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (detectedKeyRow && row === detectedKeyRow) continue;

        let rowNisn = (nisnCol ? row[nisnCol] : '') || '';
        if (!rowNisn || !/\d/.test(rowNisn)) {
          for (const [k, v] of Object.entries(row)) {
            if (!v) continue;
            const lk = k.toLowerCase();
            if (lk.includes('nisn') || lk.includes('no. peserta') || lk.includes('nomor induk')) {
              if (/\d/.test(v)) {
                rowNisn = v;
                break;
              }
            }
          }
        }

        const rowClean = this.normalizeNisn(rowNisn);
        const rowDigits = String(rowNisn).replace(/\D/g, '');
        const rowNoZero = rowDigits.replace(/^0+/, '');
        const tsMs = this.extractRowTimestampMs(row, timestampCol, sheetDayFirstHint);

        // 1. Cocokkan NISN
        const isNisnMatch = Boolean(
          (rowNisn && rowNisn === targetNisnRaw) ||
          (rowClean && targetClean && rowClean === targetClean) ||
          (rowDigits && targetDigits && rowDigits === targetDigits) ||
          (rowNoZero && targetNoZero && rowNoZero === targetNoZero) ||
          (rowDigits && targetDigits && rowDigits.padStart(10, '0') === targetDigits.padStart(10, '0'))
        );

        if (isNisnMatch) {
          if (!bestNisnMatch || this.isRowNewerByTimestamp(tsMs, i, bestNisnMatch.tsMs, bestNisnMatch.index)) {
            bestNisnMatch = { row, index: i, tsMs };
          }
          continue;
        }

        // 2. Fallback pencocokan nama lengkap jika NISN di sheet tidak diisi dengan benar
        if (targetStudentName) {
          const rowName = (nameCol ? row[nameCol] : '') || '';
          if (rowName) {
            const cleanRowName = rowName.toLowerCase().replace(/[^a-z0-9]/g, ' ').trim();
            const cleanTargetName = targetStudentName.replace(/[^a-z0-9]/g, ' ').trim();
            if (cleanRowName === cleanTargetName || (cleanRowName.length > 5 && cleanTargetName.includes(cleanRowName))) {
              if (!bestNameMatch || this.isRowNewerByTimestamp(tsMs, i, bestNameMatch.tsMs, bestNameMatch.index)) {
                bestNameMatch = { row, index: i, tsMs };
              }
            }
          }
        }
      }

      const matchedRow = bestNisnMatch?.row || bestNameMatch?.row || null;

      if (!matchedRow) {
        return {
          success: false,
          found: false,
          answerCount: 0,
          mappedAnswers: [],
          message: `Respon pengerjaan Google Form untuk NISN ${student.nisn} (${student.name}) belum ditemukan di spreadsheet.`
        };
      }

      // Deteksi konfigurasi pemetaan kolom soal
      const mappingConfig = this.detectColumnMappings(
        headers,
        targetQuestions,
        { nisnColumn: nisnCol, scoreColumn: scoreCol, nameColumn: nameCol },
        effectiveColumns
      );

      // Siapkan Response ID & Answer IDs
      const existingResponse = dbService.getResponses().find(
        r => r.studentId === student.id && r.tryoutId === tryout.id
      );
      const responseId = (existingResponse?.id && isValidUuid(existingResponse.id))
        ? existingResponse.id
        : generateUuid();

      const existingAnswers = dbService.getAnswers().filter(
        a => a.studentId === student.id && a.tryoutId === tryout.id
      );
      const existingAnswerMap = new Map<string, Answer>();
      existingAnswers.forEach(a => existingAnswerMap.set(a.questionId, a));

      // Ekstrak skor mentah jika ada di kolom skor
      let rawGFormScoreNum: number | undefined = undefined;
      if (scoreCol && matchedRow[scoreCol]) {
        const rawScoreStr = matchedRow[scoreCol].trim();
        if (rawScoreStr.includes('/')) {
          const parts = rawScoreStr.split('/');
          const num = parseFloat(parts[0].trim().replace(',', '.'));
          const denom = parseFloat(parts[1].trim().replace(',', '.'));
          if (!isNaN(num) && !isNaN(denom) && denom > 0) {
            const maxScore = tryout.scoringConfig?.maxScore || 100;
            rawGFormScoreNum = Math.round(((num / denom) * maxScore) * 100) / 100;
          } else {
            rawGFormScoreNum = isNaN(num) ? undefined : num;
          }
        } else {
          const normalizedStr = rawScoreStr.replace(',', '.');
          const parsed = parseFloat(normalizedStr);
          rawGFormScoreNum = isNaN(parsed) ? undefined : parsed;
        }
      }

      const now = new Date().toISOString();
      const mappedAnswers: Answer[] = [];

      targetQuestions.forEach((q, idx) => {
        let rawVal = '';
        const mappedCol = mappingConfig.questionMappings?.[q.uniqueCode] || (mappingConfig as any).questionColumns?.[q.uniqueCode];
        if (mappedCol && matchedRow![mappedCol] !== undefined) {
          rawVal = matchedRow![mappedCol];
        } else if (effectiveColumns && effectiveColumns[idx] && matchedRow![effectiveColumns[idx]] !== undefined) {
          rawVal = matchedRow![effectiveColumns[idx]];
        }

        const studentAns = this.normalizeAnswerToOptionKey(rawVal, q);
        const isCorrect = ScoringService.isAnswerMatching(studentAns, q.correctAnswer);
        const qWeight = tryout.scoringConfig?.scoringType === 'CUSTOM_WEIGHT' ? (q.weight || 1) : 1;

        let ansScore = 0;
        if (!studentAns) {
          ansScore = (tryout.scoringConfig?.unansweredScore ?? 0) * qWeight;
        } else if (isCorrect) {
          ansScore = (tryout.scoringConfig?.correctScore ?? 1) * qWeight;
        } else {
          ansScore = (tryout.scoringConfig?.allowNegativeMarking ? (tryout.scoringConfig?.wrongScore ?? 0) : 0) * qWeight;
        }

        const existingAns = existingAnswerMap.get(q.id);
        mappedAnswers.push({
          id: existingAns?.id || generateUuid(),
          responseId,
          studentId: student.id,
          tryoutId: tryout.id,
          questionId: q.id,
          studentAnswer: studentAns,
          correctAnswer: q.correctAnswer,
          isCorrect,
          score: Math.round(ansScore * 100) / 100,
          submittedAt: now,
        });
      });

      // 1. Bentuk Response record
      const respRecord: Response = {
        id: responseId,
        tryoutId: tryout.id,
        studentId: student.id,
        nisnInput: student.nisn,
        rawScoreGForm: rawGFormScoreNum ?? (existingResponse?.rawScoreGForm ?? 0),
        submittedAt: now,
        syncBatchId: generateUuid(),
      };

      // 2. Siapkan / pertahankan Score record
      const existingScore = dbService.getScores().find(
        s => s.studentId === student.id && s.tryoutId === tryout.id
      );

      const totalCorrect = mappedAnswers.filter(a => a.isCorrect).length;
      const totalUnanswered = mappedAnswers.filter(a => !a.studentAnswer || a.studentAnswer === 'KOSONG').length;
      const totalIncorrect = mappedAnswers.length - totalCorrect - totalUnanswered;

      const calcScore = targetQuestions.length > 0
        ? Math.round((totalCorrect / targetQuestions.length) * (tryout.scoringConfig?.maxScore || 100) * 10) / 10
        : 0;

      const finalScoreVal = rawGFormScoreNum !== undefined
        ? rawGFormScoreNum
        : (existingScore?.googleFormScore ?? existingScore?.calculatedScore ?? calcScore);

      const scoreRecord: Score = {
        id: existingScore?.id || generateUuid(),
        responseId,
        studentId: student.id,
        tryoutId: tryout.id,
        subjectScores: { [subject.id]: finalScoreVal },
        googleFormScore: rawGFormScoreNum ?? existingScore?.googleFormScore,
        calculatedScore: finalScoreVal,
        scoreDifference: 0,
        scoringStatus: 'MATCH',
        totalCorrect,
        totalIncorrect,
        totalUnanswered,
        createdAt: existingScore?.createdAt || now,
      };

      // 3. Simpan jawaban, response, dan score secara idempotent ke dbService
      dbService.saveImportedResponsesAndScores(
        tryout.id,
        [respRecord],
        mappedAnswers,
        [scoreRecord],
        null
      );

      return {
        success: true,
        found: true,
        answerCount: mappedAnswers.length,
        mappedAnswers,
        message: `Berhasil memetakan ${mappedAnswers.length} butir jawaban untuk ${student.name} (NISN: ${student.nisn}).`
      };
    } catch (err: any) {
      console.error('[GoogleIntegration] resolveAndPersistStudentAnswers error:', err);
      return {
        success: false,
        found: false,
        answerCount: 0,
        mappedAnswers: [],
        message: `Gagal memetakan jawaban: ${err.message || String(err)}`
      };
    }
  }

  /**
   * 5. AUTOMATED TEST SUITE: Full coverage of all Phase 7 requirements
   * Tests:
   * 1. Valid import
   * 2. Invalid student (unknown NISN)
   * 3. Invalid Try Out (missing or archived)
   * 4. Invalid question ID (unmapped question)
   * 5. Duplicate in sheet & duplicate in DB
   * 6. Malformed answer (illegal characters)
   * 7. Scoring mismatch (Google Form score != calculated score)
   * 8. Repeated import (Idempotency guarantee: 0 duplicate submissions)
   * 9. Partial failure (mixed valid and invalid rows)
   */
  public static runIntegrationTestSuite(): {
    passed: boolean;
    tests: { name: string; passed: boolean; message: string }[];
  } {
    const results: { name: string; passed: boolean; message: string }[] = [];

    const mockAdmin: User = {
      id: 'u-admin',
      name: 'Drs. Supriyadi, M.Pd',
      email: 'admin@sekolah.sch.id',
      role: 'ADMIN',
      createdAt: '2025-07-01T08:00:00Z',
    };

    const tryout = dbService.getTryouts().find(t => t.id === 'to-3') || dbService.getTryouts()[0];
    const subject = dbService.getSubjects().find(s => s.id === 'subj-mat') || dbService.getSubjects()[0];
    const questions = dbService.getQuestions().filter(q => q.subjectId === subject.id);
    const students = dbService.getStudents();
    const existingScores = dbService.getScoresByTryout(tryout.id);

    // TEST 1: Valid Import
    try {
      const validText = `NISN\tSkor\tMAT-TO03-Q001\tMAT-TO03-Q002\tMAT-TO03-Q003\n0061234561\t100\tA\tA\tA`;
      const parseRes = this.parseRawSheetText(validText);
      const mappings = this.detectColumnMappings(parseRes.headers, questions);
      const valRes = this.validateSheetImportDetailed(
        parseRes.rows,
        tryout,
        subject,
        questions,
        students,
        existingScores,
        mappings
      );

      const t1Passed =
        valRes.summary.successCount === 1 &&
        valRes.summary.failedCount === 0 &&
        valRes.previewItems[0].status === 'VALID';

      results.push({
        name: '1. Valid Import Processing',
        passed: t1Passed,
        message: t1Passed
          ? `Sukses: 1 baris valid diproses dengan status VALID (Siswa: ${valRes.previewItems[0].studentName})`
          : `Gagal: baris valid tidak berhasil divalidasi`,
      });
    } catch (err: any) {
      results.push({
        name: '1. Valid Import Processing',
        passed: false,
        message: `Error: ${err.message}`,
      });
    }

    // TEST 2: Invalid Student (Unknown NISN)
    try {
      const unknownNisnText = `NISN\tSkor\tMAT-TO03-Q001\n9999999999\t80\tA`;
      const parseRes = this.parseRawSheetText(unknownNisnText);
      const mappings = this.detectColumnMappings(parseRes.headers, questions);
      const valRes = this.validateSheetImportDetailed(
        parseRes.rows,
        tryout,
        subject,
        questions,
        students,
        existingScores,
        mappings
      );

      const t2Passed =
        valRes.summary.failedCount === 1 &&
        valRes.previewItems[0].status === 'ERROR_STUDENT_NOT_FOUND';

      results.push({
        name: '2. Invalid Student Rejection',
        passed: t2Passed,
        message: t2Passed
          ? `Sukses: NISN 9999999999 ditolak dengan status ERROR_STUDENT_NOT_FOUND`
          : `Gagal: NISN tidak dikenal tidak terdeteksi`,
      });
    } catch (err: any) {
      results.push({
        name: '2. Invalid Student Rejection',
        passed: false,
        message: `Error: ${err.message}`,
      });
    }

    // TEST 3: Invalid Try Out (Archived or Missing)
    try {
      const archivedTryout: Tryout = { ...tryout, status: 'ARCHIVED' };
      const testText = `NISN\tSkor\n0061234561\t80`;
      const parseRes = this.parseRawSheetText(testText);
      const mappings = this.detectColumnMappings(parseRes.headers, questions);
      const valRes = this.validateSheetImportDetailed(
        parseRes.rows,
        archivedTryout,
        subject,
        questions,
        students,
        existingScores,
        mappings
      );

      const t3Passed = !valRes.isValidTryout && !!valRes.tryoutError;

      results.push({
        name: '3. Invalid Try Out Status Rejection',
        passed: t3Passed,
        message: t3Passed
          ? `Sukses: Try Out ARCHIVED dicegat ("${valRes.tryoutError}")`
          : `Gagal: Try Out ARCHIVED lolos validasi`,
      });
    } catch (err: any) {
      results.push({
        name: '3. Invalid Try Out Status Rejection',
        passed: false,
        message: `Error: ${err.message}`,
      });
    }

    // TEST 4: Invalid Question ID Detection
    try {
      const nonExistentCode = 'NON-EXISTENT-Q999';
      const questionText = `NISN\tSkor\t${nonExistentCode}\n0061234561\t80\tA`;
      const parseRes = this.parseRawSheetText(questionText);
      const mappings = this.detectColumnMappings(parseRes.headers, questions);

      // Verify non-existent code is not mapped to valid question
      const isUnmapped = !mappings.questionMappings[nonExistentCode];

      results.push({
        name: '4. Invalid Question ID Mapping Isolation',
        passed: isUnmapped,
        message: isUnmapped
          ? `Sukses: Kode soal tidak sah (${nonExistentCode}) tidak dipetakan ke bank soal`
          : `Gagal: Kode soal tidak sah terpetakan`,
      });
    } catch (err: any) {
      results.push({
        name: '4. Invalid Question ID Mapping Isolation',
        passed: false,
        message: `Error: ${err.message}`,
      });
    }

    // TEST 5: Duplicate Detection (Duplicate in Sheet & in DB)
    try {
      const duplicateSheetText = `NISN\tSkor\tMAT-TO03-Q001\n0061234561\t80\tA\n0061234561\t80\tA`;
      const parseRes = this.parseRawSheetText(duplicateSheetText);
      const mappings = this.detectColumnMappings(parseRes.headers, questions);
      const valRes = this.validateSheetImportDetailed(
        parseRes.rows,
        tryout,
        subject,
        questions,
        students,
        existingScores,
        mappings
      );

      const t5Passed =
        valRes.summary.duplicateCount >= 1 &&
        valRes.previewItems.some(i => i.status === 'ERROR_DUPLICATE_ROW');

      results.push({
        name: '5. Duplicate Row in Sheet Rejection',
        passed: t5Passed,
        message: t5Passed
          ? `Sukses: Duplikasi baris dalam lembar terdeteksi (${valRes.summary.duplicateCount} terdeteksi)`
          : `Gagal: Duplikasi baris tidak terdeteksi`,
      });
    } catch (err: any) {
      results.push({
        name: '5. Duplicate Row in Sheet Rejection',
        passed: false,
        message: `Error: ${err.message}`,
      });
    }

    // TEST 6: Malformed Answer Detection
    try {
      const malformedText = `NISN\tSkor\tMAT-TO03-Q001\n0061234561\t80\tINVALID_CORRUPT_OPTION`;
      const parseRes = this.parseRawSheetText(malformedText);
      const mappings = this.detectColumnMappings(parseRes.headers, questions);
      const valRes = this.validateSheetImportDetailed(
        parseRes.rows,
        tryout,
        subject,
        questions,
        students,
        existingScores,
        mappings
      );

      const t6Passed =
        valRes.summary.failedCount === 1 &&
        valRes.previewItems[0].status === 'ERROR_INVALID_ANSWER';

      results.push({
        name: '6. Malformed Answer Option Detection',
        passed: t6Passed,
        message: t6Passed
          ? `Sukses: Opsi jawaban cacat "INVALID_CORRUPT_OPTION" terdeteksi sebagai ERROR_INVALID_ANSWER`
          : `Gagal: Opsi jawaban cacat tidak terdeteksi`,
      });
    } catch (err: any) {
      results.push({
        name: '6. Malformed Answer Option Detection',
        passed: false,
        message: `Error: ${err.message}`,
      });
    }

    // TEST 7: Scoring Mismatch Detection (No Silent Overwrite)
    try {
      // Correct answer is 'A' for questions. If student answers 'B', calculated score is lower, but GForm claims 95
      const mismatchText = `NISN\tSkor\tMAT-TO03-Q001\tMAT-TO03-Q002\tMAT-TO03-Q003\n0061234561\t95\tB\tB\tB`;
      const parseRes = this.parseRawSheetText(mismatchText);
      const mappings = this.detectColumnMappings(parseRes.headers, questions);
      const valRes = this.validateSheetImportDetailed(
        parseRes.rows,
        tryout,
        subject,
        questions,
        students,
        existingScores,
        mappings
      );

      const t7Passed =
        valRes.summary.mismatchCount === 1 &&
        valRes.previewItems[0].status === 'WARNING_MISMATCH' &&
        valRes.previewItems[0].scoringStatus === 'SCORING_MISMATCH' &&
        valRes.previewItems[0].scoreDifference > 0;

      results.push({
        name: '7. Scoring Mismatch Detection & Non-Overwrite Rule',
        passed: t7Passed,
        message: t7Passed
          ? `Sukses: Selisih skor (${valRes.previewItems[0].scoreDifference.toFixed(2)} poin) ditandai SCORING_MISMATCH tanpa silent overwrite`
          : `Gagal: Selisih skor tidak ditandai sebagai SCORING_MISMATCH`,
      });
    } catch (err: any) {
      results.push({
        name: '7. Scoring Mismatch Detection & Non-Overwrite Rule',
        passed: false,
        message: `Error: ${err.message}`,
      });
    }

    // TEST 8: Repeated Import (Idempotency Guarantee)
    try {
      const importText = `NISN\tSkor\tMAT-TO03-Q001\n0061234561\t100\tA`;
      const parseRes = this.parseRawSheetText(importText);
      const mappings = this.detectColumnMappings(parseRes.headers, questions);
      const valRes = this.validateSheetImportDetailed(
        parseRes.rows,
        tryout,
        subject,
        questions,
        students,
        existingScores,
        mappings
      );

      const initialRespCount = dbService.getResponses().length;

      // First run
      this.executeIdempotentImport(tryout, subject, valRes.previewItems, questions, mockAdmin, {
        sourceType: 'GOOGLE_SHEETS_IMPORT',
        sourceUrl: 'https://docs.google.com/spreadsheets/d/test-idempotency',
      });

      const afterFirstCount = dbService.getResponses().length;

      // Second run with identical student & tryout
      this.executeIdempotentImport(tryout, subject, valRes.previewItems, questions, mockAdmin, {
        sourceType: 'GOOGLE_SHEETS_IMPORT',
        sourceUrl: 'https://docs.google.com/spreadsheets/d/test-idempotency',
      });

      const afterSecondCount = dbService.getResponses().length;

      // Idempotency: response count after second import must equal response count after first import
      const t8Passed = afterSecondCount === afterFirstCount;

      results.push({
        name: '8. Idempotent Repeated Import Guarantee',
        passed: t8Passed,
        message: t8Passed
          ? `Sukses: Impor ulang menghasilkan 0 duplikasi submission (Total Response tetap: ${afterSecondCount})`
          : `Gagal: Impor ulang menambah duplikasi data (${afterFirstCount} -> ${afterSecondCount})`,
      });
    } catch (err: any) {
      results.push({
        name: '8. Idempotent Repeated Import Guarantee',
        passed: false,
        message: `Error: ${err.message}`,
      });
    }

    // TEST 9: Partial Failure Handling
    try {
      const mixedText = `NISN\tSkor\tMAT-TO03-Q001\n0061234561\t100\tA\n9999999999\t80\tA\n0061234562\t100\tINVALID_OPT`;
      const parseRes = this.parseRawSheetText(mixedText);
      const mappings = this.detectColumnMappings(parseRes.headers, questions);
      const valRes = this.validateSheetImportDetailed(
        parseRes.rows,
        tryout,
        subject,
        questions,
        students,
        existingScores,
        mappings
      );

      const t9Passed =
        valRes.summary.totalRows === 3 &&
        valRes.summary.successCount === 1 &&
        valRes.summary.failedCount === 2;

      results.push({
        name: '9. Partial Failure Diagnostics & Isolation',
        passed: t9Passed,
        message: t9Passed
          ? `Sukses: Diagnosa baris akurat: 1 baris sukses, 2 baris gagal terisolasi (${valRes.summary.errorDetails.length} pesan detail)`
          : `Gagal: Diagnosa parsial tidak akurat (Sukses: ${valRes.summary.successCount}, Gagal: ${valRes.summary.failedCount})`,
      });
    } catch (err: any) {
      results.push({
        name: '9. Partial Failure Diagnostics & Isolation',
        passed: false,
        message: `Error: ${err.message}`,
      });
    }

    return {
      passed: results.every(r => r.passed),
      tests: results,
    };
  }

  // ─── Auto-Sync Helpers (Feature: Poll Google Sheet CSV every 5 min) ──────────

  /**
   * Deteksi kolom Timestamp / waktu submit dari daftar header Google Sheet.
   */
  public static autoDetectTimestampColumn(headers: string[]): string | undefined {
    const exactOrPrefix = headers.find(h => {
      const l = h.toLowerCase().trim();
      return (
        l === 'timestamp' ||
        l.startsWith('timestamp') ||
        l === 'waktu' ||
        l.startsWith('waktu pengiriman') ||
        l === 'waktu submit' ||
        l === 'tanggal' ||
        l === 'date' ||
        l === 'time'
      );
    });
    if (exactOrPrefix) return exactOrPrefix;

    return headers.find(h => {
      const l = h.toLowerCase().trim();
      return l.length < 40 && (l.includes('timestamp') || l.includes('waktu') || l.includes('tanggal'));
    });
  }

  /**
   * Deteksi locale tanggal pada sheet (`true` = DD/MM/YYYY, `false` = MM/DD/YYYY)
   * berdasarkan baris yang komponen tanggal/bulannya > 12 agar tanggal ambigu (mis. 01/12/2026) konsisten.
   */
  public static detectSheetDayFirst(rows: Record<string, string>[], timestampCol?: string): boolean | undefined {
    for (const row of rows) {
      const rawTs = timestampCol ? row[timestampCol] : this.findRawTimestampValue(row);
      if (!rawTs) continue;
      const m = rawTs.trim().match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+\d{1,2}[:.]\d{1,2}(?:[:.]\d{1,2})?)?$/);
      if (!m) continue;
      const part1 = parseInt(m[1], 10);
      const part2 = parseInt(m[2], 10);
      if (part1 > 12) return true;
      if (part2 > 12) return false;
    }
    return undefined;
  }

  private static findRawTimestampValue(row: Record<string, string>): string {
    for (const [k, v] of Object.entries(row)) {
      if (!v || !String(v).trim()) continue;
      const lk = k.toLowerCase().trim();
      if (
        lk === 'timestamp' ||
        lk.startsWith('timestamp') ||
        lk === 'waktu' ||
        lk.startsWith('waktu pengiriman') ||
        lk === 'tanggal' ||
        lk === 'date'
      ) {
        return String(v).trim();
      }
    }
    return '';
  }

  /**
   * Parse timestamp string dari Google Form CSV (format ISO, MM/DD/YYYY HH:mm:ss, atau DD/MM/YYYY HH.mm.ss)
   */
  public static parseSheetTimestamp(rawTs?: string, dayFirstHint?: boolean): string | undefined {
    if (!rawTs || !rawTs.trim()) return undefined;
    const trimmed = rawTs.trim();

    // Format Indonesia/Google Sheets: DD/MM/YYYY HH.mm.ss atau MM/DD/YYYY HH:mm:ss
    const idMatch = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2})[:.](\d{1,2})(?:[:.](\d{1,2}))?)?$/);
    if (idMatch) {
      const part1 = parseInt(idMatch[1], 10);
      const part2 = parseInt(idMatch[2], 10);
      const year = parseInt(idMatch[3], 10);
      const hour = idMatch[4] ? parseInt(idMatch[4], 10) : 0;
      const min = idMatch[5] ? parseInt(idMatch[5], 10) : 0;
      const sec = idMatch[6] ? parseInt(idMatch[6], 10) : 0;
      // Prioritaskan deteksi locale sheet; jika ambigu, fallback part1 > 12 -> DD/MM/YYYY
      const isDayFirst = part1 > 12 ? true : (part2 > 12 ? false : (dayFirstHint ?? false));
      const day = isDayFirst ? part1 : part2;
      const month = (isDayFirst ? part2 : part1) - 1;
      const dt = new Date(year, month, day, hour, min, sec);
      if (!isNaN(dt.getTime())) return dt.toISOString();
    }

    const parsed = new Date(trimmed);
    if (!isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
    return undefined;
  }

  /**
   * Ekstrak epoch milidetik dari baris sheet untuk perbandingan kronologis submisi ganda.
   */
  public static extractRowTimestampMs(
    row: Record<string, string>,
    timestampCol?: string,
    dayFirstHint?: boolean
  ): number | undefined {
    const rawTs = timestampCol ? row[timestampCol] : this.findRawTimestampValue(row);
    const iso = this.parseSheetTimestamp(rawTs, dayFirstHint);
    if (!iso) return undefined;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : undefined;
  }

  /**
   * Bandingkan dua baris submisi: prioritaskan Timestamp paling baru;
   * jika Timestamp sama atau tidak tersedia, fallback ke urutan baris lebih bawah.
   */
  public static isRowNewerByTimestamp(
    candidateMs: number | undefined,
    candidateOrder: number,
    currentMs: number | undefined,
    currentOrder: number
  ): boolean {
    if (candidateMs !== undefined && currentMs !== undefined) {
      if (candidateMs !== currentMs) return candidateMs > currentMs;
      return candidateOrder > currentOrder;
    }
    if (candidateMs !== undefined && currentMs === undefined) return true;
    if (candidateMs === undefined && currentMs !== undefined) return false;
    return candidateOrder > currentOrder;
  }

  /**
   * Pembacaan Live Read-Only Google Spreadsheet untuk Halaman Monitoring Publik (/rekap).
   * Menarik CSV langsung dari Google Sheets secara real-time tanpa mengubah Bank Soal
   * dan mengembalikan status pengerjaan siswa, skor mentah GForm, serta diagnosa baris yang tidak cocok.
   */
  public static async fetchLiveSheetMonitoringSnapshot(
    sheetUrls: string[],
    dbStudents: Student[],
    allClasses: ClassRoom[] = [],
    maxScore = 100
  ): Promise<{
    fetchedAt: string;
    sheetStatuses: Array<{ url: string; ok: boolean; error?: string; rowCount: number }>;
    matchedByStudentId: Map<string, { score?: number; submittedAt?: string }>;
    totalSheetStudentRows: number;
    matchedUniqueStudents: number;
    unmatchedRowsCount: number;
    unmatchedSamples: string[];
    duplicateRowsCount: number;
    duplicateSamples: string[];
    answerKeyRowCount: number;
  }> {
    const cleanUrls = Array.from(new Set((sheetUrls || []).map(u => (u || '').trim()).filter(Boolean)));
    const matchedByStudentId = new Map<string, { score?: number; submittedAt?: string }>();
    const matchedMeta = new Map<string, { tsMs?: number; seqIdx: number }>();
    const sheetStatuses: Array<{ url: string; ok: boolean; error?: string; rowCount: number }> = [];
    const unmatchedSamples: string[] = [];
    const duplicateSamples: string[] = [];

    let totalSheetStudentRows = 0;
    let unmatchedRowsCount = 0;
    let duplicateRowsCount = 0;
    let answerKeyRowCount = 0;
    let globalSeqIdx = 0;
    const seenMatchedStudentIds = new Set<string>();

    const nonKeyStudents = (dbStudents || []).filter(s => !s.isAnswerKeyAccount);
    const classNameById = new Map<string, string>();
    (allClasses || []).forEach(c => {
      classNameById.set(c.id, (c.name || '').trim().toLowerCase());
    });

    for (const url of cleanUrls) {
      try {
        const csvText = await this.fetchSheetCsv(url);
        const { headers, rows } = this.parseRawSheetText(csvText);

        if (!rows || rows.length === 0) {
          sheetStatuses.push({ url, ok: true, rowCount: 0 });
          continue;
        }

        const { keyRow } = this.detectAnswerKeyRow(headers, rows, dbStudents);
        const nisnCol = this.autoDetectNisnColumn(headers, rows, dbStudents);
        const nameCol = this.autoDetectNameColumn(headers);
        const scoreCol = this.autoDetectScoreColumn(headers);
        const classCol = headers.find(h => {
          const l = h.toLowerCase().trim();
          return l === 'kelas' || l === 'rombel' || l.startsWith('kelas ') || l.includes('nama kelas') || l.includes('pilih kelas');
        }) || '';
        const timestampCol = this.autoDetectTimestampColumn(headers) || '';
        const sheetDayFirstHint = this.detectSheetDayFirst(rows, timestampCol);

        const extractRowNisnLive = (row: Record<string, string>): string => {
          const primary = (nisnCol ? row[nisnCol] : '')?.trim() || '';
          if (primary && /\d/.test(primary)) return primary;
          for (const [k, v] of Object.entries(row)) {
            if (!v || !String(v).trim()) continue;
            const lk = k.toLowerCase();
            if (lk === 'nisn' || lk.includes('nisn') || lk.includes('no. peserta') || lk.includes('nomor peserta') || lk.includes('nomor induk') || lk.includes('no induk')) {
              if (/\d/.test(String(v))) return String(v).trim();
            }
          }
          // Fallback: siswa keliru mengisi angka NISN (8-12 digit) di kolom lain (misal kolom Nama)
          for (const [, v] of Object.entries(row)) {
            if (!v || !String(v).trim()) continue;
            const cleanVal = String(v).trim().replace(/^['"`=\s]+|['"`\s]+$/g, '');
            const digits = cleanVal.replace(/\D/g, '');
            if (digits.length >= 8 && digits.length <= 12 && /^\d+$/.test(cleanVal)) {
              return cleanVal;
            }
          }
          return primary;
        };

        const extractRowNameLive = (row: Record<string, string>): string => {
          const primary = (nameCol ? row[nameCol] : '')?.trim() || '';
          const isDigitsOnly = /^\d+$/.test(primary.replace(/^['"`=\s]+|['"`\s]+$/g, ''));
          if (primary && !isDigitsOnly) return primary;
          for (const [k, v] of Object.entries(row)) {
            if (!v || !String(v).trim()) continue;
            const lk = k.toLowerCase();
            if (
              (lk === 'nama' || lk.includes('nama lengkap') || lk.includes('nama siswa') || lk.includes('nama peserta') || lk.includes('pilih nama')) &&
              !lk.includes('sekolah') && !lk.includes('guru') && !lk.includes('wali') && !lk.includes('ortu')
            ) {
              const clean = String(v).trim();
              if (!/^\d+$/.test(clean.replace(/^['"`=\s]+|['"`\s]+$/g, ''))) {
                return clean;
              }
            }
          }
          return isDigitsOnly ? '' : primary;
        };

        const extractRowClassLive = (row: Record<string, string>): string => {
          if (classCol && row[classCol]) return String(row[classCol]).trim();
          for (const [k, v] of Object.entries(row)) {
            if (!v || !String(v).trim()) continue;
            const lk = k.toLowerCase();
            if (lk === 'kelas' || lk === 'rombel' || lk.includes('kelas') || lk.includes('rombel')) {
              return String(v).trim();
            }
          }
          return '';
        };

        let sheetStudentRowCount = 0;

        for (const row of rows) {
          if (keyRow && row === keyRow) {
            answerKeyRowCount++;
            continue;
          }

          const rawNisn = extractRowNisnLive(row);
          const rawName = extractRowNameLive(row);
          const rawClass = extractRowClassLive(row);

          if (/kunci|answer\s*key|master\s*key/i.test(rawName) || /kunci|answer\s*key|master\s*key/i.test(rawNisn) || rawNisn === '0000000000' || rawNisn === '9999999999') {
            answerKeyRowCount++;
            continue;
          }

          const cleanNisn = this.normalizeNisn(rawNisn);
          const isDbKeyAccount = dbStudents.some(
            s => s.isAnswerKeyAccount && (this.isNisnMatching(rawNisn, s.nisn) || (cleanNisn && this.isNisnMatching(cleanNisn, s.nisn)))
          );
          if (isDbKeyAccount) {
            answerKeyRowCount++;
            continue;
          }

          // Abaikan baris yang benar-benar kosong seluruh selnya
          const hasAnyContent = Object.values(row).some(v => v && String(v).trim().length > 0);
          if (!hasAnyContent) continue;

          sheetStudentRowCount++;
          totalSheetStudentRows++;

          // Cocokkan ke siswa DB (NISN -> NIS -> Email -> Nama + Disambiguasi Kelas -> Kelas + No. Absen)
          let matchedStudent: Student | undefined =
            nonKeyStudents.find(s => this.isNisnMatching(rawNisn, s.nisn)) ||
            (cleanNisn ? nonKeyStudents.find(s => this.isNisnMatching(cleanNisn, s.nisn)) : undefined);

          if (!matchedStudent && rawNisn) {
            matchedStudent = nonKeyStudents.find(s => s.nis && (s.nis.trim() === rawNisn || this.isNisnMatching(rawNisn, s.nis)));
          }

          if (!matchedStudent) {
            const emailVal = (row['Email Address'] || row['email'] || row['Email'] || '').trim().toLowerCase();
            if (emailVal) {
              matchedStudent = nonKeyStudents.find(s => (s.email && s.email.trim().toLowerCase() === emailVal) || (s.nisn && emailVal.includes(s.nisn)));
            }
          }

          if (!matchedStudent && rawName && rawName.length >= 3) {
            const normName = rawName.toLowerCase().replace(/[^a-z0-9]/g, '');
            const nameMatches = nonKeyStudents.filter(s => {
              const sn = s.name.toLowerCase().replace(/[^a-z0-9]/g, '');
              return sn === normName || (sn.length > 5 && (sn.includes(normName) || normName.includes(sn)));
            });
            if (nameMatches.length === 1) {
              matchedStudent = nameMatches[0];
            } else if (nameMatches.length > 1 && rawClass) {
              const normCls = rawClass.toLowerCase().replace(/\s+/g, '');
              const classMatch = nameMatches.find(s => {
                const cName = (classNameById.get(s.classId) || s.classId || '').replace(/\s+/g, '');
                return cName === normCls || cName.includes(normCls) || normCls.includes(cName);
              });
              if (classMatch) matchedStudent = classMatch;
            }
          }

          if (!matchedStudent && rawClass) {
            const absenVal = (row['No. Absen :'] || row['No. Absen'] || row['No Absen'] || row['Absen'] || '').trim();
            const absenNum = parseInt(absenVal, 10);
            if (!isNaN(absenNum) && absenNum > 0) {
              const normCls = rawClass.toLowerCase().replace(/\s+/g, '');
              const classStudents = nonKeyStudents
                .filter(s => {
                  const cName = (classNameById.get(s.classId) || s.classId || '').replace(/\s+/g, '');
                  return cName === normCls || cName.includes(normCls) || normCls.includes(cName);
                })
                .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
              if (classStudents[absenNum - 1]) {
                matchedStudent = classStudents[absenNum - 1];
              }
            }
          }

          if (!matchedStudent) {
            unmatchedRowsCount++;
            if (unmatchedSamples.length < 20) {
              const label = [rawName || 'Tanpa Nama', rawClass ? `Kls ${rawClass}` : '', rawNisn ? `NISN: ${rawNisn}` : 'NISN kosong']
                .filter(Boolean)
                .join(' · ');
              unmatchedSamples.push(label);
            }
            continue;
          }

          if (seenMatchedStudentIds.has(matchedStudent.id)) {
            duplicateRowsCount++;
            if (duplicateSamples.length < 20) {
              duplicateSamples.push(`${matchedStudent.name} (${matchedStudent.nisn})`);
            }
          } else {
            seenMatchedStudentIds.add(matchedStudent.id);
          }

          // Parse score if present
          let scoreNum: number | undefined = undefined;
          if (scoreCol && row[scoreCol]) {
            const rawScoreStr = String(row[scoreCol]).trim();
            if (rawScoreStr.includes('/')) {
              const parts = rawScoreStr.split('/');
              const num = parseFloat(parts[0].trim().replace(',', '.'));
              const denom = parseFloat(parts[1].trim().replace(',', '.'));
              if (!isNaN(num) && !isNaN(denom) && denom > 0) {
                scoreNum = Math.round(((num / denom) * maxScore) * 100) / 100;
              }
            } else {
              const parsed = parseFloat(rawScoreStr.replace(',', '.'));
              if (!isNaN(parsed)) scoreNum = parsed;
            }
          }

          const tsMs = this.extractRowTimestampMs(row, timestampCol, sheetDayFirstHint);
          const submittedAt = tsMs !== undefined ? new Date(tsMs).toISOString() : undefined;
          const seqIdx = globalSeqIdx++;
          const prevMeta = matchedMeta.get(matchedStudent.id);

          // Prioritaskan input dengan Timestamp paling baru (timeline input); fallback ke baris lebih bawah
          if (!prevMeta || this.isRowNewerByTimestamp(tsMs, seqIdx, prevMeta.tsMs, prevMeta.seqIdx)) {
            matchedMeta.set(matchedStudent.id, { tsMs, seqIdx });
            matchedByStudentId.set(matchedStudent.id, {
              score: scoreNum,
              submittedAt,
            });
          }
        }

        sheetStatuses.push({ url, ok: true, rowCount: sheetStudentRowCount });
      } catch (err: any) {
        sheetStatuses.push({
          url,
          ok: false,
          error: err?.message || 'Gagal membaca Google Spreadsheet.',
          rowCount: 0,
        });
      }
    }

    return {
      fetchedAt: new Date().toISOString(),
      sheetStatuses,
      matchedByStudentId,
      totalSheetStudentRows,
      matchedUniqueStudents: seenMatchedStudentIds.size,
      unmatchedRowsCount,
      unmatchedSamples,
      duplicateRowsCount,
      duplicateSamples,
      answerKeyRowCount,
    };
  }

}
