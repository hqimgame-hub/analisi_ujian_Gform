-- ============================================================
-- SUPABASE MIGRATION: 016_add_exam_package_student_visibility.sql
-- Fitur: Kontrol Visibilitas Wadah Ujian di Portal Siswa (Per Wadah & Jenjang)
-- ============================================================
-- Mengizinkan Admin menentukan wadah mana saja yang ditampilkan pada halaman
-- siswa (misalnya kelas 9 hanya Try Out, kelas 7 & 8 hanya SAT) tanpa mengubah
-- status kerja guru maupun menghapus data nilai/analisis yang sudah ada.
--
-- CARA MENJALANKAN DI SUPABASE:
-- 1. Buka dashboard https://app.supabase.com -> Pilih Project Anda
-- 2. Masuk ke menu "SQL Editor" di bilah samping kiri
-- 3. Klik "New Query", tempel kode di bawah ini, lalu klik "Run".
-- ============================================================

ALTER TABLE public.exam_packages
ADD COLUMN IF NOT EXISTS show_in_student_portal BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE public.exam_packages
ADD COLUMN IF NOT EXISTS student_visible_grades JSONB DEFAULT NULL;
