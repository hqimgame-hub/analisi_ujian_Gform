import React, { useState, useMemo, useEffect } from 'react';
import {
  Award, BarChart3, CheckCircle2, AlertTriangle, FileSpreadsheet,
  Download, Filter, Search, School, BookOpen, Users, HelpCircle,
  TrendingUp, CheckSquare, Sparkles, ChevronRight, Info, RefreshCw,
  ExternalLink, X, AlertCircle
} from 'lucide-react';
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, ReferenceLine, Cell, Legend
} from 'recharts';
import { ExamPackage, ClassRoom, Subject, Student, Score, Question, Answer, Material, Competency, Tryout, User } from '../../types/database';
import { SumatifAnalyticsService, TeacherSumatifAnalytics } from '../../services/sumatifAnalytics';
import { AnalyticsService, QuestionAnalysisResult } from '../../services/analytics';
import { ExportService, TeacherStudentScoreExportItem } from '../../services/export';
import { DatabaseService } from '../../services/database';
import { GoogleIntegrationService } from '../../services/googleIntegration';

interface GuruSumatifAnalyticsSectionProps {
  packages: ExamPackage[];
  selectedPackageId: string;
  onSelectPackageId: (id: string) => void;
  activeSubject: Subject | null;
  onSelectSubjectId?: (id: string) => void;
  onSyncSubjectSheet?: (pkg: ExamPackage, subjectId: string) => Promise<void>;
  classes: ClassRoom[];
  students: Student[];
  scores: Score[];
  questions: Question[];
  answers: Answer[];
  subjects: Subject[];
  materials?: Material[];
  competencies?: Competency[];
  tryouts?: Tryout[];
  dbService?: DatabaseService;
  currentUser?: User;
  onShowToast: (msg: string) => void;
}

export const GuruSumatifAnalyticsSection: React.FC<GuruSumatifAnalyticsSectionProps> = ({
  packages,
  selectedPackageId,
  onSelectPackageId,
  activeSubject,
  onSelectSubjectId,
  onSyncSubjectSheet,
  classes,
  students,
  scores,
  questions,
  answers,
  subjects,
  materials = [],
  competencies = [],
  tryouts = [],
  dbService,
  currentUser,
  onShowToast,
}) => {
  // Sub-tabs navigation inside Sumatif Analytics
  const [subTab, setSubTab] = useState<'KKTP_SUMMARY' | 'PSYCHOMETRICS' | 'REKAP_RAPOR'>('KKTP_SUMMARY');
  const [summaryClassFilter, setSummaryClassFilter] = useState('ALL');
  const [classFilter, setClassFilter] = useState('ALL');
  const [psychometricsClassFilter, setPsychometricsClassFilter] = useState('ALL');
  const [searchStudent, setSearchStudent] = useState('');
  const [kktpStatusFilter, setKktpStatusFilter] = useState<'ALL' | 'TUNTAS' | 'REMEDIAL'>('ALL');
  const [classChartMode, setClassChartMode] = useState<'COUNT' | 'AVERAGE'>('COUNT');
  const [isSyncingDirect, setIsSyncingDirect] = useState(false);
  const [syncErrorModal, setSyncErrorModal] = useState<{
    subjectName: string;
    errorMsg: string;
    sheetUrl: string;
  } | null>(null);

  // Fallbacks ke dbService jika props awal masih kosong saat rehidrasi frame-1
  const effectivePackages = useMemo(() => {
    if (packages && packages.length > 0) return packages;
    if (dbService) {
      const all = dbService.getExamPackages().filter(p => p.assessmentType === 'SAS' || p.assessmentType === 'SAT');
      if (currentUser?.role === 'ADMIN') return all;
      const allowed = new Set(dbService.getTeacherAllowedSubjectIds(currentUser));
      return all.filter(pkg => (pkg.subjects || []).some(sub => allowed.has(sub.subjectId)));
    }
    return [];
  }, [packages, dbService, currentUser]);

  const effectiveAllSubjects = useMemo(() => {
    if (subjects && subjects.length > 0) return subjects;
    return dbService ? dbService.getSubjects() : [];
  }, [subjects, dbService]);

  const effectiveStudents = useMemo(() => {
    if (students && students.length > 0) return students;
    return dbService ? dbService.getStudents() : [];
  }, [students, dbService]);

  const effectiveClasses = useMemo(() => {
    if (classes && classes.length > 0) return classes;
    return dbService ? dbService.getClasses() : [];
  }, [classes, dbService]);

  const effectiveQuestions = useMemo(() => {
    if (questions && questions.length > 0) return questions;
    return dbService ? dbService.getQuestions() : [];
  }, [questions, dbService]);

  const effectiveAnswers = useMemo(() => {
    if (answers && answers.length > 0) return answers;
    return dbService ? dbService.getAnswers() : [];
  }, [answers, dbService]);

  // Wadah aktif terpilih
  const activePackage = useMemo(() => {
    if (selectedPackageId) {
      return effectivePackages.find(p => p.id === selectedPackageId) || effectivePackages[0] || null;
    }
    return effectivePackages[0] || null;
  }, [effectivePackages, selectedPackageId]);

  // Filter daftar mapel berdasarkan wewenang guru (jika role GURU)
  const allowedTeacherSubjectIds = useMemo(() => {
    if (!currentUser || currentUser.role === 'ADMIN' || !dbService) return null;
    return new Set(dbService.getTeacherAllowedSubjectIds(currentUser));
  }, [currentUser, dbService]);

  const teacherPermittedSubjects = useMemo(() => {
    if (!allowedTeacherSubjectIds) return effectiveAllSubjects;
    return effectiveAllSubjects.filter(s => allowedTeacherSubjectIds.has(s.id));
  }, [effectiveAllSubjects, allowedTeacherSubjectIds]);

  // Daftar mapel yang diujikan dalam paket ini yang berhak diakses oleh guru
  const availablePackageSubjects = useMemo(() => {
    if (!activePackage) return teacherPermittedSubjects;
    const pkgSubjIds = (activePackage.subjects || []).map(s => s.subjectId);
    const inPkg = teacherPermittedSubjects.filter(s => pkgSubjIds.includes(s.id));
    return inPkg.length > 0 ? inPkg : teacherPermittedSubjects;
  }, [activePackage, teacherPermittedSubjects]);

  // Mapel aktif terpilih (mendukung perpindahan mapel jika guru mengampu > 1 mapel)
  const [selectedSubjId, setSelectedSubjId] = useState<string>(activeSubject?.id || '');
  useEffect(() => {
    if (activeSubject?.id && availablePackageSubjects.some(s => s.id === activeSubject.id)) {
      setSelectedSubjId(activeSubject.id);
    } else if (availablePackageSubjects.length > 0) {
      setSelectedSubjId(availablePackageSubjects[0].id);
    }
  }, [activeSubject?.id, availablePackageSubjects]);

  const effectiveSubject = useMemo(() => {
    if (selectedSubjId) {
      const match = availablePackageSubjects.find(s => s.id === selectedSubjId);
      if (match) return match;
    }
    return availablePackageSubjects[0] || activeSubject || null;
  }, [selectedSubjId, availablePackageSubjects, activeSubject]);

  // Target classes for this package (Cascading Class Filter)
  const targetClassesForPackage = useMemo(() => {
    if (!activePackage) return effectiveClasses;
    const targetIds = activePackage.targetClassIds || [];
    if (targetIds.length === 0) return effectiveClasses;
    const filtered = effectiveClasses.filter(c => targetIds.includes(c.id));
    return filtered.length > 0 ? filtered : effectiveClasses;
  }, [activePackage, effectiveClasses]);

  // Tryouts gabungan (mengambil tryout terbaru dari dbService agar realtime)
  const effectiveTryouts = useMemo(() => {
    if (dbService) {
      return dbService.getTryouts() || tryouts || [];
    }
    return tryouts || [];
  }, [dbService, tryouts]);

  // Skor gabungan (mengambil skor terbaru dari dbService agar realtime)
  const effectiveScores = useMemo(() => {
    if (dbService) {
      return dbService.getScores() || scores || [];
    }
    return scores || [];
  }, [dbService, scores]);

  // Hitung Analytics Sumatif menggunakan SumatifAnalyticsService (scoping ketat ke wadah paket ini)
  const analytics: TeacherSumatifAnalytics | null = useMemo(() => {
    if (!activePackage || !effectiveSubject) return null;
    return SumatifAnalyticsService.calculateTeacherAnalytics(
      effectiveSubject.id,
      activePackage,
      effectiveScores,
      effectiveStudents,
      targetClassesForPackage,
      effectiveQuestions,
      effectiveAnswers,
      effectiveAllSubjects,
      effectiveTryouts
    );
  }, [activePackage, effectiveSubject, effectiveScores, effectiveStudents, targetClassesForPackage, effectiveQuestions, effectiveAnswers, effectiveAllSubjects, effectiveTryouts]);

  // Perhitungan metrik ringkasan untuk Tab 1 responsif terhadap filter rombel/kelas
  const summaryMetrics = useMemo(() => {
    if (!analytics || analytics.studentCount === 0) {
      return {
        avg: 0,
        passingRate: 0,
        passingCount: 0,
        remedialCount: 0,
        highest: 0,
        lowest: 0,
        totalStudents: 0,
      };
    }
    if (summaryClassFilter === 'ALL') {
      return {
        avg: analytics.averageScore,
        passingRate: analytics.passingRatePct,
        passingCount: analytics.passingCount,
        remedialCount: analytics.remedialCount,
        highest: analytics.highestScore,
        lowest: analytics.lowestScore,
        totalStudents: analytics.studentCount,
      };
    }
    const selClass = targetClassesForPackage.find(c => c.id === summaryClassFilter);
    const classStudents = analytics.studentRankings.filter(s => s.className === selClass?.name);
    const count = classStudents.length;
    const scoresList = classStudents.map(s => s.score);
    const sum = scoresList.reduce((a, b) => a + b, 0);
    const avg = count > 0 ? Math.round((sum / count) * 10) / 10 : 0;
    const highest = count > 0 ? Math.max(...scoresList) : 0;
    const lowest = count > 0 ? Math.min(...scoresList) : 0;
    const passed = classStudents.filter(s => s.isPassed).length;
    const remedial = count - passed;
    const passRate = count > 0 ? Math.round((passed / count) * 100) : 0;

    return {
      avg,
      passingRate: passRate,
      passingCount: passed,
      remedialCount: remedial,
      highest,
      lowest,
      totalStudents: count,
    };
  }, [analytics, summaryClassFilter, targetClassesForPackage]);

  // Breakdown capaian per rombel target (difilter jika pengguna memilih kelas tertentu)
  const classBreakdowns = useMemo(() => {
    if (!analytics) return [];
    const sourceClasses = summaryClassFilter === 'ALL'
      ? targetClassesForPackage
      : targetClassesForPackage.filter(c => c.id === summaryClassFilter);

    return sourceClasses.map(cls => {
      const classStudents = analytics.studentRankings.filter(s => s.className === cls.name);
      const studentCount = classStudents.length;
      const scoresList = classStudents.map(s => s.score);
      const sum = scoresList.reduce((a, b) => a + b, 0);
      const avg = studentCount > 0 ? Math.round((sum / studentCount) * 10) / 10 : 0;
      const highest = studentCount > 0 ? Math.max(...scoresList) : 0;
      const lowest = studentCount > 0 ? Math.min(...scoresList) : 0;
      const passed = classStudents.filter(s => s.isPassed).length;
      const remedial = studentCount - passed;
      const passRate = studentCount > 0 ? Math.round((passed / studentCount) * 100) : 0;
      return {
        classId: cls.id,
        className: cls.name,
        studentCount,
        averageScore: avg,
        highestScore: highest,
        lowestScore: lowest,
        passingCount: passed,
        remedialCount: remedial,
        passingRatePct: passRate,
      };
    });
  }, [analytics, targetClassesForPackage, summaryClassFilter]);

  // Rekap seluruh rombel target (independen dari filter kelas, untuk grafik perbandingan antar-kelas)
  const allClassBreakdowns = useMemo(() => {
    if (!analytics) return [];
    return targetClassesForPackage.map(cls => {
      const classStudents = analytics.studentRankings.filter(s => s.className === cls.name);
      const studentCount = classStudents.length;
      const scoresList = classStudents.map(s => s.score);
      const sum = scoresList.reduce((a, b) => a + b, 0);
      const avg = studentCount > 0 ? Math.round((sum / studentCount) * 10) / 10 : 0;
      const highest = studentCount > 0 ? Math.max(...scoresList) : 0;
      const lowest = studentCount > 0 ? Math.min(...scoresList) : 0;
      const passed = classStudents.filter(s => s.isPassed).length;
      const remedial = studentCount - passed;
      const passRate = studentCount > 0 ? Math.round((passed / studentCount) * 100) : 0;
      return {
        classId: cls.id,
        className: cls.name,
        studentCount,
        averageScore: avg,
        highestScore: highest,
        lowestScore: lowest,
        passingCount: passed,
        remedialCount: remedial,
        passingRatePct: passRate,
      };
    });
  }, [analytics, targetClassesForPackage]);

  // Distribusi rentang nilai siswa berdasarkan KKM (KKTP)
  const scoreDistributionData = useMemo(() => {
    if (!analytics) return [];
    const targetStudents = summaryClassFilter === 'ALL'
      ? analytics.studentRankings
      : analytics.studentRankings.filter(s => {
          const selClass = targetClassesForPackage.find(c => c.id === summaryClassFilter);
          return selClass ? s.className === selClass.name : true;
        });

    const kkm = analytics.passingGrade || 75;
    const total = targetStudents.length;

    // Menyiapkan 5 interval capaian kompetensi adaptif terhadap KKTP
    const rangeDefs = [
      {
        key: 'UNDER_60',
        range: '< 60',
        label: '< 60 (Perlu Intervensi)',
        filterFn: (score: number) => score < 60,
        color: '#f43f5e', // Rose / Merah
        isPassed: false,
      },
      {
        key: 'APPROACHING_KKM',
        range: `60 - ${Math.max(60, kkm - 1)}`,
        label: `60 - ${Math.max(60, kkm - 1)} (Belum Tuntas)`,
        filterFn: (score: number) => score >= 60 && score < kkm,
        color: '#f59e0b', // Oranye / Amber
        isPassed: false,
      },
      {
        key: 'AT_KKM',
        range: `${kkm} - 84`,
        label: `${kkm} - 84 (Tuntas Baik)`,
        filterFn: (score: number) => score >= kkm && score < 85,
        color: '#10b981', // Emerald / Hijau
        isPassed: true,
      },
      {
        key: 'ABOVE_KKM',
        range: '85 - 92',
        label: '85 - 92 (Mahir / Sangat Baik)',
        filterFn: (score: number) => score >= 85 && score < 93,
        color: '#0284c7', // Sky Blue
        isPassed: true,
      },
      {
        key: 'EXEMPLARY',
        range: '93 - 100',
        label: '93 - 100 (Istimewa / Optimal)',
        filterFn: (score: number) => score >= 93,
        color: '#6366f1', // Indigo
        isPassed: true,
      },
    ];

    return rangeDefs
      .filter(d => {
        if (d.key === 'APPROACHING_KKM' && kkm <= 60) return false;
        if (d.key === 'AT_KKM' && kkm >= 85) return false;
        return true;
      })
      .map(d => {
        const matchingStudents = targetStudents.filter(s => d.filterFn(s.score));
        const count = matchingStudents.length;
        const pct = total > 0 ? Math.round((count / total) * 100) : 0;
        return {
          range: d.range,
          label: d.label,
          count,
          percentage: pct,
          color: d.color,
          isPassed: d.isPassed,
        };
      });
  }, [analytics, summaryClassFilter, targetClassesForPackage]);

  // Saring data siswa untuk Tab Rekap Rapor
  const filteredStudentRankings = useMemo(() => {
    if (!analytics) return [];
    return analytics.studentRankings.filter(s => {
      // 1. Filter rombel/kelas
      if (classFilter !== 'ALL') {
        const studentObj = students.find(st => st.id === s.studentId);
        const selClass = targetClassesForPackage.find(c => c.id === classFilter);
        if (studentObj) {
          if (studentObj.classId !== classFilter) return false;
        } else if (selClass && s.className !== selClass.name) {
          return false;
        }
      }
      // 2. Filter status ketuntasan KKTP
      if (kktpStatusFilter === 'TUNTAS' && !s.isPassed) return false;
      if (kktpStatusFilter === 'REMEDIAL' && s.isPassed) return false;
      // 3. Search query nama/nisn
      if (searchStudent.trim()) {
        const q = searchStudent.toLowerCase();
        return (
          s.studentName.toLowerCase().includes(q) ||
          (s.nisn && s.nisn.includes(q)) ||
          s.className.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [analytics, classFilter, kktpStatusFilter, searchStudent, students, targetClassesForPackage]);

  // Handler Ekspor Nilai Siswa ke Excel (.xlsx) dengan Filter Rombel & Keseluruhan
  const handleExportScoresExcel = (specificClassId?: string) => {
    if (!analytics || analytics.studentRankings.length === 0) {
      onShowToast('Tidak ada data nilai siswa untuk diekspor.');
      return;
    }

    const effClassFilter = specificClassId !== undefined ? specificClassId : classFilter;
    const isOverall = effClassFilter === 'ALL';
    const targetClassObj = targetClassesForPackage.find(c => c.id === effClassFilter);
    const scopeLabel = isOverall ? 'Semua Kelas (Keseluruhan)' : (targetClassObj?.name ? `Kelas ${targetClassObj.name}` : 'Kelas Terpilih');

    // Filter siswa sesuai kelas yang dipilih (atau semua siswa jika ALL)
    let exportStudents = analytics.studentRankings;
    if (!isOverall) {
      exportStudents = analytics.studentRankings.filter(s => {
        const studentObj = students.find(st => st.id === s.studentId);
        if (studentObj) return studentObj.classId === effClassFilter;
        return targetClassObj && s.className === targetClassObj.name;
      });
    }

    if (exportStudents.length === 0) {
      onShowToast(`Tidak ada siswa terdata untuk ${scopeLabel}.`);
      return;
    }

    const exportItems: TeacherStudentScoreExportItem[] = exportStudents.map((s, idx) => {
      const studentObj = students.find(st => st.id === s.studentId);
      return {
        rank: isOverall ? s.rank : (idx + 1),
        nisn: s.nisn || studentObj?.nisn || '',
        nis: studentObj?.nis || '',
        name: s.studentName,
        className: s.className || targetClassObj?.name || '-',
        score: s.score,
        passingGrade: analytics.passingGrade,
        isPassed: s.isPassed,
        scoreStatus: s.isPassed ? 'TUNTAS KKTP' : 'REMEDIAL',
      };
    });

    const schoolProf = dbService?.getSchoolProfile();
    const fileName = ExportService.exportTeacherStudentScoresExcel({
      packageTitle: activePackage?.title || 'Asesmen Sumatif',
      packageCode: activePackage?.code,
      subjectName: effectiveSubject?.name || 'Mata Pelajaran',
      passingGrade: analytics.passingGrade,
      classFilterLabel: scopeLabel,
      isOverall,
      students: exportItems,
      schoolProfile: schoolProf,
      teacherName: currentUser?.name,
    });

    onShowToast(`Laporan Nilai Siswa Excel ('${fileName}') berhasil diunduh!`);
  };

  // Handler Export CSV Nilai Siap Rapor
  const handleExportCsv = () => {
    if (!analytics || filteredStudentRankings.length === 0) {
      onShowToast('Tidak ada data nilai untuk diekspor.');
      return;
    }

    const headers = ['Peringkat', 'NISN', 'Nama Siswa', 'Kelas', 'Nilai Murni', 'KKTP', 'Status Ketuntasan'];
    const rows = filteredStudentRankings.map(r => [
      r.rank,
      `'${r.nisn || ''}`,
      `"${r.studentName.replace(/"/g, '""')}"`,
      `"${r.className}"`,
      r.score,
      analytics.passingGrade,
      r.isPassed ? 'TUNTAS' : 'REMEDIAL',
    ]);

    const csvContent = [headers.join(','), ...rows.map(e => e.join(','))].join('\n');
    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Rekap_Nilai_${activePackage?.code || 'SUMATIF'}_${effectiveSubject?.code || 'MAPEL'}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    onShowToast(`File CSV nilai ${effectiveSubject?.name || 'Mapel'} berhasil diunduh.`);
  };

  // ── KALKULASI ANALISIS BUTIR SOAL MURNI & PSIKOMETRI (SEPERTI TRY OUT) ──
  const matchedSumatifTryout = useMemo(() => {
    if (!activePackage || !effectiveSubject) return null;
    const pkgCode = (activePackage.code || '').toLowerCase().trim();
    return (
      effectiveTryouts.find(t =>
        (t.packageId === activePackage.id || (pkgCode && t.code.toLowerCase().startsWith(pkgCode))) &&
        (t.subjectId === effectiveSubject.id || (effectiveSubject.name && t.title.toLowerCase().includes(effectiveSubject.name.toLowerCase())))
      ) || null
    );
  }, [effectiveTryouts, activePackage, effectiveSubject]);

  const relevantSubjectQuestions = useMemo(() => {
    if (!effectiveSubject) return [];
    if (matchedSumatifTryout && dbService) {
      const qFromTryout = dbService.getQuestionsForTryout(matchedSumatifTryout.id, effectiveSubject.id);
      if (qFromTryout.length > 0) return qFromTryout;
    }
    return questions
      .filter(q => q.subjectId === effectiveSubject.id)
      .sort((a, b) => (a.questionNumber || 0) - (b.questionNumber || 0));
  }, [questions, effectiveSubject, matchedSumatifTryout, dbService]);

  const targetClassStudentsForPsychometrics = useMemo(() => {
    let list = students;
    if (activePackage?.targetClassIds && activePackage.targetClassIds.length > 0) {
      list = list.filter(s => activePackage.targetClassIds!.includes(s.classId));
    }
    if (psychometricsClassFilter !== 'ALL') {
      list = list.filter(s => s.classId === psychometricsClassFilter);
    }
    return list;
  }, [students, activePackage, psychometricsClassFilter]);

  const targetStudentIdSet = useMemo(
    () => new Set(targetClassStudentsForPsychometrics.map(s => s.id)),
    [targetClassStudentsForPsychometrics]
  );

  const questionAnalysisResults: QuestionAnalysisResult[] = useMemo(() => {
    if (!effectiveSubject) return [];

    // Prioritas 1: Jika tryout ID terhubung di database dan dbService tersedia, gunakan getQuestionAnalysis
    if (matchedSumatifTryout && dbService) {
      const dbCalc = dbService.getQuestionAnalysis(
        matchedSumatifTryout.id,
        effectiveSubject.id,
        psychometricsClassFilter === 'ALL' ? undefined : psychometricsClassFilter,
        currentUser
      );
      if (dbCalc && dbCalc.length > 0) return dbCalc;
    }

    // Prioritas 2: Hitung langsung dengan calculateQuestionItemAnalysis dari AnalyticsService (scoping ke tryout wadah ini)
    if (relevantSubjectQuestions.length > 0 && matchedSumatifTryout) {
      const qIds = new Set(relevantSubjectQuestions.map(q => q.id));
      const filteredAns = answers.filter(a =>
        qIds.has(a.questionId) &&
        targetStudentIdSet.has(a.studentId) &&
        a.tryoutId === matchedSumatifTryout.id
      );
      const filteredScores = scores.filter(s =>
        targetStudentIdSet.has(s.studentId) &&
        s.tryoutId === matchedSumatifTryout.id
      );

      if (filteredAns.length > 0) {
        const directCalc = AnalyticsService.calculateQuestionItemAnalysis(
          relevantSubjectQuestions,
          filteredAns,
          filteredScores,
          materials,
          competencies
        );
        if (directCalc && directCalc.length > 0) return directCalc;
      }
    }

    // Prioritas 3: Standarisasi dari analytics.questionStats (SumatifAnalyticsService)
    if (analytics && analytics.questionStats.length > 0) {
      return analytics.questionStats.map((qs, idx) => {
        const qNum = qs.questionNumber || idx + 1;
        const matchingQ = relevantSubjectQuestions.find(q => (q.questionNumber || idx + 1) === qNum);
        const correctKey = (matchingQ?.correctAnswer || 'A').toUpperCase();
        const totalResp = qs.totalResponses || 1;
        const pVal = qs.facilityValue;
        const dVal = qs.discriminationIndex ?? 0;
        const isReview = qs.isReviewRecommended;

        const isKeyE = correctKey === 'E' || /^[E][\.\)\:\-\s]/.test(correctKey) || correctKey.split(',').map(s => s.trim()).includes('E');
        const hasValidE = isKeyE || (Array.isArray(matchingQ?.options) && matchingQ.options.some(o => o.key.toUpperCase() === 'E' && o.text && !o.text.toLowerCase().startsWith('pilihan') && !['CAMPURAN', 'DIAFAN', 'MODERN', '6 CM', 'IBU', 'PAGI HARI'].includes(o.text.trim().toUpperCase())));
        const optKeys = hasValidE ? ['A', 'B', 'C', 'D', 'E'] : ['A', 'B', 'C', 'D'];
        const otherKeys = optKeys.filter(k => k !== correctKey);

        // Coba ambil distribusi nyata dari DB answers terlebih dahulu (akurat)
        const distStats: Record<string, any> = {};
        const distCounts: Record<string, number> = {};

        if (matchingQ && matchedSumatifTryout && effectiveAnswers.length > 0) {
          // Hitung distribusi dari data answers nyata
          const qAnswers = effectiveAnswers.filter(
            a => a.questionId === matchingQ.id && a.tryoutId === matchedSumatifTryout.id
          );
          if (qAnswers.length > 0) {
            optKeys.forEach(k => { distCounts[k] = 0; });
            distCounts['KOSONG'] = 0;
            qAnswers.forEach(a => {
              const rawAns = (a.studentAnswer || '').trim();
              const upper = rawAns.toUpperCase();
              if (!rawAns || ['-', 'KOSONG', 'NULL', 'N/A', 'TIDAK DIJAWAB', 'BELUM DIJAWAB'].includes(upper)) {
                distCounts['KOSONG'] = (distCounts['KOSONG'] || 0) + 1;
              } else if (optKeys.includes(upper)) {
                distCounts[upper] = (distCounts[upper] || 0) + 1;
              } else if (matchingQ) {
                const norm = GoogleIntegrationService.normalizeAnswerToOptionKey(rawAns, matchingQ);
                if (norm && optKeys.includes(norm)) {
                  distCounts[norm] = (distCounts[norm] || 0) + 1;
                } else if (a.isCorrect && optKeys.includes(correctKey)) {
                  distCounts[correctKey] = (distCounts[correctKey] || 0) + 1;
                } else {
                  distCounts['KOSONG'] = (distCounts['KOSONG'] || 0) + 1;
                }
              }
            });
            optKeys.forEach(k => {
              const count = distCounts[k] || 0;
              distStats[k] = {
                count,
                percentage: Math.round((count / totalResp) * 100),
                isCorrect: k === correctKey,
                isMisleading: k !== correctKey && count > (distCounts[correctKey] || qs.correctCount) && count > 0,
              };
            });
            if (distCounts['KOSONG'] > 0) {
              distStats['KOSONG'] = { count: distCounts['KOSONG'], percentage: Math.round((distCounts['KOSONG'] / totalResp) * 100), isCorrect: false, isMisleading: false };
            }
          }
        }

        // Fallback: jika tidak ada data answers nyata, gunakan hanya correctCount (tanpa estimasi distribusi distraktor)
        if (Object.keys(distStats).length === 0) {
          distCounts[correctKey] = qs.correctCount;
          distStats[correctKey] = {
            count: qs.correctCount,
            percentage: Math.round((qs.correctCount / totalResp) * 100),
            isCorrect: true,
            isMisleading: false,
          };
          // Untuk distraktor, tampilkan wrongCount total tapi TIDAK dibagi rata (tidak akurat)
          // Biarkan 0 agar tidak menyesatkan guru
          otherKeys.forEach(k => {
            distCounts[k] = 0;
            distStats[k] = { count: 0, percentage: 0, isCorrect: false, isMisleading: false };
          });
        }

        const qId = matchingQ?.id || `q-sum-${qNum}`;
        const tryoutId = matchedSumatifTryout?.id || activePackage?.id || `pkg-${activePackage?.id}`;

        const diffCategory: 'MUDAH' | 'SEDANG' | 'SULIT' = pVal > 0.70 ? 'MUDAH' : pVal >= 0.30 ? 'SEDANG' : 'SULIT';
        const discCategory: 'SANGAT_BAIK' | 'BAIK' | 'CUKUP' | 'BURUK' = dVal >= 0.40 ? 'SANGAT_BAIK' : dVal >= 0.30 ? 'BAIK' : dVal >= 0.20 ? 'CUKUP' : 'BURUK';

        return {
          id: `qa-${qId}`,
          tryoutId,
          questionId: qId,
          questionNumber: qNum,
          uniqueCode: matchingQ?.uniqueCode || `SOAL-${String(qNum).padStart(2, '0')}`,
          questionText: matchingQ?.questionText || qs.questionText || `Butir Soal Nomor ${qNum}`,
          correctAnswer: correctKey,
          options: matchingQ?.options || [
            { key: 'A', text: 'Pilihan A' },
            { key: 'B', text: 'Pilihan B' },
            { key: 'C', text: 'Pilihan C' },
            { key: 'D', text: 'Pilihan D' },
            { key: 'E', text: 'Pilihan E' },
          ],
          totalRespondents: totalResp,
          correctCount: qs.correctCount,
          incorrectCount: qs.wrongCount,
          unansweredCount: 0,
          correctPercentage: Math.round(pVal * 100),
          incorrectPercentage: Math.round((1 - pVal) * 100),
          unansweredPercentage: 0,
          difficultyIndex: pVal,
          difficultyCategory: diffCategory,
          discriminationIndex: dVal,
          discriminationCategory: discCategory,
          distractorCounts: distCounts,
          informativeStatus: (pVal >= 0.70 ? 'Easy' : pVal >= 0.30 ? 'Moderate' : 'Difficult') as any,
          discriminationStatus: (dVal >= 0.40 ? 'Good Discrimination' : dVal >= 0.20 ? 'Moderate Discrimination' : 'Poor Discrimination') as any,
          distractorStats: distStats,
          reviewRecommendation: isReview ? 'Needs Review' : 'Good / Valid Question',
          reviewReasons: isReview ? ['Daya pembeda rendah atau tingkat kesukaran ekstrem'] : [],
          pedagogicalNote: isReview
            ? 'Butir soal perlu ditelaah kembali konstruksi distraktor atau kejelasan teks sebelum digunakan kembali.'
            : 'Butir soal memiliki mutu baik dan daya pembeda yang memadai untuk bank soal.',
          subjectId: effectiveSubject.id,
          materialId: matchingQ?.materialId || '',
          competencyId: matchingQ?.competencyId || '',
        };
      });
    }

    return [];
  }, [
    effectiveSubject,
    matchedSumatifTryout,
    dbService,
    psychometricsClassFilter,
    currentUser,
    relevantSubjectQuestions,
    answers,
    effectiveAnswers,
    targetStudentIdSet,
    scores,
    materials,
    competencies,
    analytics,
  ]);

  // Handler Export Item Analysis Excel
  const handleExportItemAnalysisExcel = () => {
    if (questionAnalysisResults.length === 0) {
      onShowToast('Tidak ada data butir soal untuk diunduh.');
      return;
    }
    const pkgTitle = activePackage ? `${activePackage.code} - ${activePackage.title}` : 'Asesmen Sumatif';
    const subName = effectiveSubject?.name || 'Mata Pelajaran';
    const activeCls = classes.find(c => c.id === psychometricsClassFilter);
    const classScope = activeCls ? `Kelas ${activeCls.name}` : 'Semua Kelas (Keseluruhan)';
    const schoolProf = dbService?.getSchoolProfile();

    const fileName = ExportService.exportItemAnalysisExcel(
      pkgTitle,
      subName,
      questionAnalysisResults,
      classScope,
      schoolProf
    );
    onShowToast(`Laporan Analisis Butir Soal Excel ('${fileName}') berhasil diunduh!`);
  };

  // EMPTY STATE: Jika belum ada wadah SAS / SAT yang dibuat
  if (effectivePackages.length === 0) {
    return (
      <div className="bg-slate-50/70 dark:bg-slate-900/40 border-2 border-dashed border-slate-200 dark:border-slate-800 rounded-3xl p-12 text-center max-w-2xl mx-auto space-y-4 my-8">
        <div className="w-16 h-16 mx-auto rounded-3xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-400 dark:text-slate-500 shadow-inner">
          <Award className="w-8 h-8" />
        </div>
        <div className="space-y-1.5">
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200">
            Belum Ada Data Asesmen SAT / SAS
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed max-w-md mx-auto">
            Halaman ini khusus menyajikan analisis ketuntasan KKTP dan psikometri soal untuk ujian sumatif resmi semesteran. Hubungi admin untuk membuat paket SAS atau SAT terlebih dahulu.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* ── TOP CONTEXT SWITCHER: BILAH PEMILIH WADAH MULTI-JENJANG ── */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-xl bg-emerald-50 dark:bg-emerald-950 flex items-center justify-center text-emerald-600">
                <Award className="w-4 h-4" />
              </div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Pusat Analisis Asesmen Sumatif (SAS &amp; SAT)
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Evaluasi ketercapaian KKM (KKTP) per kelas dan psikometri butir soal untuk mata pelajaran <strong>{effectiveSubject?.name || 'Mata Pelajaran'}</strong>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-slate-500 hidden sm:inline">Pilih Wadah:</span>
              {/* Context Selector: Pill buttons jika <= 3, select jika > 3 */}
              {effectivePackages.length <= 4 ? (
                <div className="flex items-center gap-1.5 p-1 bg-slate-100 dark:bg-slate-800 rounded-2xl">
                  {effectivePackages.map(pkg => {
                    const isSelected = pkg.id === activePackage?.id;
                    const isSAT = pkg.assessmentType === 'SAT';
                    return (
                      <button
                        key={pkg.id}
                        type="button"
                        onClick={() => onSelectPackageId(pkg.id)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                          isSelected
                            ? 'bg-emerald-600 text-white shadow-xs'
                            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        <span className="text-[10px] opacity-80">{isSAT ? 'SAT' : 'SAS'}</span>
                        <span className="truncate max-w-[140px]">{pkg.title}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <select
                  value={activePackage?.id || ''}
                  onChange={e => onSelectPackageId(e.target.value)}
                  className="px-3.5 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-200 cursor-pointer"
                >
                  {effectivePackages.map(pkg => (
                    <option key={pkg.id} value={pkg.id}>
                      [{pkg.assessmentType}] {pkg.title}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* Pilihan Mata Pelajaran (Hanya muncul dropdown jika guru mengampu > 1 mapel di paket ini) */}
            {availablePackageSubjects.length > 1 ? (
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-slate-500 hidden sm:inline">Mapel:</span>
                <select
                  value={effectiveSubject?.id || ''}
                  onChange={e => {
                    setSelectedSubjId(e.target.value);
                    if (onSelectSubjectId) onSelectSubjectId(e.target.value);
                  }}
                  className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-200 cursor-pointer"
                >
                  {availablePackageSubjects.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.code})
                    </option>
                  ))}
                </select>
              </div>
            ) : effectiveSubject ? (
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-slate-500 hidden sm:inline">Mapel:</span>
                <span className="px-3 py-1 bg-emerald-100/80 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 rounded-xl text-xs font-bold">
                  {effectiveSubject.name} ({effectiveSubject.code})
                </span>
              </div>
            ) : null}
          </div>
        </div>

        {/* Ringkasan Konteks Wadah Terpilih */}
        {activePackage && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-100 dark:border-emerald-900/60 rounded-2xl text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 flex-1">
              <div className="flex items-center gap-2 text-emerald-900 dark:text-emerald-200">
                <School className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>
                  Target: <strong>{targetClassesForPackage.map(c => c.name).join(', ') || 'Semua Kelas'}</strong>
                </span>
              </div>
              <div className="flex items-center gap-2 text-emerald-900 dark:text-emerald-200">
                <BookOpen className="w-4 h-4 text-indigo-600 shrink-0" />
                <span>
                  Mapel: <strong>{effectiveSubject?.name}</strong> · KKM (KKTP): <strong>{analytics?.passingGrade || effectiveSubject?.passingGrade || 75}</strong>
                </span>
              </div>
              <div className="flex items-center gap-2 text-emerald-900 dark:text-emerald-200">
                <Users className="w-4 h-4 text-teal-600 shrink-0" />
                <span>
                  Respon: <strong>{analytics?.studentCount || 0} Siswa</strong> ({analytics?.passingRatePct || 0}% Tuntas)
                </span>
              </div>
            </div>

            {/* Tombol Sinkronkan Google Sheet */}
            {onSyncSubjectSheet && activePackage && effectiveSubject && (
              <button
                type="button"
                disabled={isSyncingDirect}
                onClick={async () => {
                  setIsSyncingDirect(true);
                  try {
                    await onSyncSubjectSheet(activePackage, effectiveSubject.id);
                    onShowToast('Sinkronisasi respons siswa berhasil.');
                  } catch (err: any) {
                    const subItem = activePackage?.subjects?.find(s => s.subjectId === effectiveSubject.id);
                    const matchedTo = effectiveTryouts.find(t => t.packageId === activePackage?.id && t.subjectId === effectiveSubject.id);
                    const sheetUrl = subItem?.googleSheetUrl || matchedTo?.googleSheetUrl || '';

                    setSyncErrorModal({
                      subjectName: effectiveSubject.name,
                      errorMsg: err.message || 'Gagal menarik data dari Google Spreadsheet.',
                      sheetUrl,
                    });
                    onShowToast(`Sinkronisasi gagal: ${err.message}`);
                  } finally {
                    setIsSyncingDirect(false);
                  }
                }}
                className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 rounded-xl text-xs font-bold transition-all cursor-pointer disabled:opacity-60 shadow-2xs"
                title="Tarik atau perbarui respons terbaru dari Google Sheet"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncingDirect ? 'animate-spin' : ''}`} />
                <span>{isSyncingDirect ? 'Menyinkronkan...' : 'Sinkronkan Sheet'}</span>
              </button>
            )}
          </div>
        )}

        {/* ── 3 SUB-TABS NAVIGASI UTAMA ── */}
        <div className="flex items-center gap-1.5 border-t border-slate-100 dark:border-slate-800/80 pt-3">
          <button
            type="button"
            onClick={() => setSubTab('KKTP_SUMMARY')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-2 ${
              subTab === 'KKTP_SUMMARY'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <BarChart3 className="w-4 h-4" />
            <span>1. Grafik &amp; Ketuntasan KKTP</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('PSYCHOMETRICS')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-2 ${
              subTab === 'PSYCHOMETRICS'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <HelpCircle className="w-4 h-4" />
            <span>2. Analisis Butir Soal &amp; Psikometri</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('REKAP_RAPOR')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-2 ${
              subTab === 'REKAP_RAPOR'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>3. Rekapitulasi Nilai Siap Rapor</span>
          </button>
        </div>
      </div>

      {/* ── KONTEN SUB-TAB 1: GRAFIK & KETUNTASAN KKTP ── */}
      {subTab === 'KKTP_SUMMARY' && (
        <div className="space-y-6">
          {analytics && analytics.studentCount > 0 ? (
            <>
              {/* Filter Rombel Interaktif Tab 1 */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-2xs">
                <div className="flex items-center gap-2">
                  <Filter className="w-4 h-4 text-emerald-600" />
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                    Filter Analisis Rombel / Kelas:
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={summaryClassFilter}
                    onChange={e => setSummaryClassFilter(e.target.value)}
                    className="px-3 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-200 cursor-pointer"
                  >
                    <option value="ALL">Semua Kelas Target ({targetClassesForPackage.length} Kelas)</option>
                    {targetClassesForPackage.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => handleExportScoresExcel(summaryClassFilter)}
                    className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-2xs transition-colors shrink-0"
                    title="Unduh Rekapitulasi Nilai Siswa ke Excel (.xlsx)"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Unduh Nilai Excel (.xlsx)</span>
                  </button>
                </div>
              </div>

              {/* Summary Metric Cards (Responsif Terhadap Filter Kelas) */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 shadow-xs">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                    Rata-rata Nilai
                  </span>
                  <div className="flex items-baseline gap-1 mt-1.5">
                    <span className="text-3xl font-black text-indigo-600 dark:text-indigo-400">
                      {summaryMetrics.avg}
                    </span>
                    <span className="text-xs text-slate-400">/ 100</span>
                  </div>
                  <span className="text-[10px] text-slate-400 mt-1 block">
                    Batas KKM (KKTP): {analytics.passingGrade}
                  </span>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 shadow-xs">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                    Tingkat Ketuntasan
                  </span>
                  <div className="flex items-baseline gap-1 mt-1.5">
                    <span className="text-3xl font-black text-emerald-600 dark:text-emerald-400">
                      {summaryMetrics.passingRate}%
                    </span>
                    <span className="text-xs text-slate-400">({summaryMetrics.passingCount} siswa)</span>
                  </div>
                  <span className="text-[10px] text-emerald-600 font-semibold mt-1 block">
                    Nilai ≥ Batas KKM
                  </span>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 shadow-xs">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                    Perlu Remedial
                  </span>
                  <div className="flex items-baseline gap-1 mt-1.5">
                    <span
                      className={`text-3xl font-black ${
                        summaryMetrics.remedialCount > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400'
                      }`}
                    >
                      {summaryMetrics.remedialCount}
                    </span>
                    <span className="text-xs text-slate-400">siswa</span>
                  </div>
                  <span className="text-[10px] text-rose-500 font-semibold mt-1 block">
                    Nilai &lt; KKM ({analytics.passingGrade})
                  </span>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 shadow-xs">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                    Rentang Nilai
                  </span>
                  <div className="flex items-baseline gap-2 mt-1.5">
                    <span className="text-2xl font-black text-teal-600 dark:text-teal-400">
                      {summaryMetrics.highest}
                    </span>
                    <span className="text-xs text-slate-400">s/d</span>
                    <span className="text-2xl font-black text-amber-600 dark:text-amber-400">
                      {summaryMetrics.lowest}
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-400 mt-1 block">
                    Tertinggi / Terendah
                  </span>
                </div>
              </div>

              {/* ── GRAFIK ANALISIS KETUNTASAN & DISTRIBUSI NILAI (2 KOLOM RESPONSIVE) ── */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* GRAFIK 1: REKAP KETUNTASAN SISWA PER KELAS */}
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 shadow-xs space-y-4 flex flex-col justify-between">
                  <div>
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                          <BarChart3 className="w-4 h-4 text-emerald-600" />
                          <span>Komposisi Ketuntasan per Rombel</span>
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {classChartMode === 'COUNT'
                            ? 'Jumlah siswa Tuntas (≥ KKTP) vs Remedial (< KKTP) tiap kelas.'
                            : `Rata-rata capaian nilai per rombel terhadap batas KKTP (${analytics.passingGrade}).`}
                        </p>
                      </div>

                      {/* Mode Toggle Button */}
                      <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl self-start sm:self-auto">
                        <button
                          type="button"
                          onClick={() => setClassChartMode('COUNT')}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                            classChartMode === 'COUNT'
                              ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 shadow-2xs'
                              : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                          }`}
                        >
                          Jumlah Siswa
                        </button>
                        <button
                          type="button"
                          onClick={() => setClassChartMode('AVERAGE')}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                            classChartMode === 'AVERAGE'
                              ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-400 shadow-2xs'
                              : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                          }`}
                        >
                          Rata-rata Skor
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Body Chart 1 */}
                  <div className="h-[280px] w-full pt-2">
                    <ResponsiveContainer width="100%" height="100%">
                      {classChartMode === 'COUNT' ? (
                        <BarChart
                          data={classBreakdowns}
                          margin={{ top: 15, right: 10, left: -15, bottom: 5 }}
                        >
                          <XAxis
                            dataKey="className"
                            tick={{ fontSize: 11, fontWeight: 700 }}
                            interval={0}
                          />
                          <YAxis
                            tick={{ fontSize: 11 }}
                            allowDecimals={false}
                          />
                          <Tooltip
                            content={({ active, payload }) => {
                              if (!active || !payload || !payload.length) return null;
                              const d = payload[0]?.payload;
                              if (!d) return null;
                              return (
                                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-xl text-xs space-y-2">
                                  <div className="font-bold text-slate-900 dark:text-slate-100 border-b border-slate-100 dark:border-slate-800 pb-1.5 flex items-center justify-between gap-4">
                                    <span>Kelas {d.className}</span>
                                    <span className="text-[10px] text-slate-400 font-mono">
                                      KKTP: {analytics.passingGrade}
                                    </span>
                                  </div>
                                  <div className="space-y-1">
                                    <div className="flex items-center justify-between gap-4 text-emerald-600 dark:text-emerald-400 font-semibold">
                                      <span className="flex items-center gap-1.5">
                                        <span className="w-2 h-2 rounded-full bg-emerald-500" />
                                        Tuntas:
                                      </span>
                                      <span className="font-mono font-bold">
                                        {d.passingCount} siswa ({d.passingRatePct}%)
                                      </span>
                                    </div>
                                    <div className="flex items-center justify-between gap-4 text-rose-500 dark:text-rose-400 font-semibold">
                                      <span className="flex items-center gap-1.5">
                                        <span className="w-2 h-2 rounded-full bg-rose-500" />
                                        Remedial:
                                      </span>
                                      <span className="font-mono font-bold">
                                        {d.remedialCount} siswa ({100 - d.passingRatePct}%)
                                      </span>
                                    </div>
                                  </div>
                                  <div className="border-t border-slate-100 dark:border-slate-800 pt-1.5 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                                    <span>Total: <strong>{d.studentCount} Siswa</strong></span>
                                    <span>Rata-rata: <strong className="text-indigo-600 dark:text-indigo-400">{d.averageScore}</strong></span>
                                  </div>
                                </div>
                              );
                            }}
                          />
                          <Legend
                            verticalAlign="top"
                            align="right"
                            iconType="circle"
                            iconSize={8}
                            wrapperStyle={{ fontSize: '11px', paddingBottom: '8px' }}
                          />
                          <Bar
                            dataKey="passingCount"
                            name="Siswa Tuntas"
                            fill="#10b981"
                            radius={[4, 4, 0, 0]}
                          />
                          <Bar
                            dataKey="remedialCount"
                            name="Perlu Remedial"
                            fill="#f43f5e"
                            radius={[4, 4, 0, 0]}
                          />
                        </BarChart>
                      ) : (
                        <BarChart
                          data={classBreakdowns}
                          margin={{ top: 15, right: 10, left: -15, bottom: 5 }}
                        >
                          <XAxis
                            dataKey="className"
                            tick={{ fontSize: 11, fontWeight: 700 }}
                            interval={0}
                          />
                          <YAxis
                            domain={[0, 100]}
                            tick={{ fontSize: 11 }}
                          />
                          <Tooltip
                            content={({ active, payload }) => {
                              if (!active || !payload || !payload.length) return null;
                              const d = payload[0]?.payload;
                              if (!d) return null;
                              const isAbove = d.averageScore >= analytics.passingGrade;
                              const diff = Math.round((d.averageScore - analytics.passingGrade) * 10) / 10;
                              return (
                                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-xl text-xs space-y-2">
                                  <div className="font-bold text-slate-900 dark:text-slate-100 border-b border-slate-100 dark:border-slate-800 pb-1.5 flex items-center justify-between gap-4">
                                    <span>Kelas {d.className}</span>
                                    <span
                                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                        isAbove
                                          ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                                          : 'bg-amber-50 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                                      }`}
                                    >
                                      {isAbove ? `+${diff} Poin vs KKTP` : `${diff} Poin vs KKTP`}
                                    </span>
                                  </div>
                                  <div className="flex items-center justify-between gap-4">
                                    <span className="text-slate-600 dark:text-slate-400">Rata-rata Skor:</span>
                                    <span className="font-mono font-bold text-base text-indigo-600 dark:text-indigo-400">
                                      {d.averageScore}
                                    </span>
                                  </div>
                                  <div className="flex items-center justify-between gap-4 text-[11px] text-slate-500 dark:text-slate-400">
                                    <span>Nilai Tertinggi: <strong className="text-emerald-600">{d.highestScore}</strong></span>
                                    <span>Terendah: <strong className="text-rose-500">{d.lowestScore}</strong></span>
                                  </div>
                                </div>
                              );
                            }}
                          />
                          <ReferenceLine
                            y={analytics.passingGrade}
                            stroke="#6366f1"
                            strokeDasharray="4 4"
                            label={{
                              value: `Batas KKTP (${analytics.passingGrade})`,
                              position: 'top',
                              fill: '#6366f1',
                              fontSize: 10,
                              fontWeight: 700,
                            }}
                          />
                          <Bar
                            dataKey="averageScore"
                            name="Rata-rata Kelas"
                            radius={[6, 6, 0, 0]}
                          >
                            {classBreakdowns.map((cb, idx) => (
                              <Cell
                                key={`cell-avg-${idx}`}
                                fill={cb.averageScore >= analytics.passingGrade ? '#10b981' : '#f59e0b'}
                              />
                            ))}
                          </Bar>
                        </BarChart>
                      )}
                    </ResponsiveContainer>
                  </div>

                  {/* Footer Keterangan Chart 1 */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
                    <div className="flex items-center gap-3">
                      <span className="flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
                        Tuntas (≥ {analytics.passingGrade})
                      </span>
                      <span className="flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-rose-500" />
                        Remedial (&lt; {analytics.passingGrade})
                      </span>
                    </div>
                    <span className="font-semibold text-slate-600 dark:text-slate-300">
                      Total {classBreakdowns.length} Rombel
                    </span>
                  </div>
                </div>

                {/* GRAFIK 2: DISTRIBUSI SEBARAN RENTANG NILAI SISWA */}
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 shadow-xs space-y-4 flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                          <TrendingUp className="w-4 h-4 text-indigo-600" />
                          <span>Distribusi Sebaran Nilai Siswa</span>
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Frekuensi persebaran nilai murni siswa per interval capaian kompetensi.
                        </p>
                      </div>
                      <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                        KKTP: {analytics.passingGrade}
                      </span>
                    </div>
                  </div>

                  {/* Body Chart 2 */}
                  <div className="h-[280px] w-full pt-2">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={scoreDistributionData}
                        margin={{ top: 15, right: 10, left: -15, bottom: 5 }}
                      >
                        <XAxis
                          dataKey="range"
                          tick={{ fontSize: 11, fontWeight: 700 }}
                        />
                        <YAxis
                          tick={{ fontSize: 11 }}
                          allowDecimals={false}
                        />
                        <Tooltip
                          content={({ active, payload }) => {
                            if (!active || !payload || !payload.length) return null;
                            const item = payload[0]?.payload;
                            if (!item) return null;
                            return (
                              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-xl text-xs space-y-2">
                                <div className="font-bold text-slate-900 dark:text-slate-100 border-b border-slate-100 dark:border-slate-800 pb-1.5 flex items-center justify-between gap-3">
                                  <span>Rentang Skor: {item.range}</span>
                                  <span
                                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                      item.isPassed
                                        ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                                        : 'bg-rose-50 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                                    }`}
                                  >
                                    {item.isPassed ? 'Tuntas KKTP' : 'Belum Tuntas'}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between gap-4">
                                  <span className="text-slate-600 dark:text-slate-400">Jumlah Siswa:</span>
                                  <span className="font-mono font-bold text-sm text-slate-900 dark:text-slate-100">
                                    {item.count} Siswa ({item.percentage}%)
                                  </span>
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                  Kategori: <strong>{item.label}</strong>
                                </div>
                              </div>
                            );
                          }}
                        />
                        <Bar
                          dataKey="count"
                          name="Jumlah Siswa"
                          radius={[6, 6, 0, 0]}
                        >
                          {scoreDistributionData.map((entry, index) => (
                            <Cell key={`cell-dist-${index}`} fill={entry.color} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>

                  {/* Footer Legend Bar Chart 2 */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[10px] text-slate-500 dark:text-slate-400">
                    <div className="flex flex-wrap items-center gap-2">
                      {scoreDistributionData.map((d, i) => (
                        <span key={i} className="inline-flex items-center gap-1 font-medium">
                          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: d.color }} />
                          <span>{d.range}</span>
                        </span>
                      ))}
                    </div>
                    <span className="font-semibold text-slate-600 dark:text-slate-300">
                      Basis: {summaryMetrics.totalStudents} Siswa
                    </span>
                  </div>
                </div>
              </div>

              {/* Tabel Ketuntasan per Rombel Target */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 shadow-xs space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <School className="w-4 h-4 text-emerald-600" />
                      <span>Capaian Ketuntasan per Rombel Target</span>
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Perbandingan performa dan persentase tuntas KKM (KKTP) per kelas yang ditargetkan pada wadah ini.
                    </p>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold uppercase tracking-wider">
                      <tr>
                        <th className="px-4 py-3 rounded-l-xl">Kelas</th>
                        <th className="px-4 py-3">Peserta</th>
                        <th className="px-4 py-3">Rata-rata</th>
                        <th className="px-4 py-3">Tertinggi</th>
                        <th className="px-4 py-3">Terendah</th>
                        <th className="px-4 py-3">Tuntas</th>
                        <th className="px-4 py-3">Remedial</th>
                        <th className="px-4 py-3 rounded-r-xl">Ketuntasan (%)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {classBreakdowns.map(cb => (
                        <tr key={cb.classId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                          <td className="px-4 py-3 font-bold text-slate-900 dark:text-slate-100">
                            {cb.className}
                          </td>
                          <td className="px-4 py-3 font-semibold">{cb.studentCount} Siswa</td>
                          <td className="px-4 py-3 font-black text-indigo-600 dark:text-indigo-400">
                            {cb.averageScore}
                          </td>
                          <td className="px-4 py-3 font-bold text-emerald-600">{cb.highestScore}</td>
                          <td className="px-4 py-3 font-bold text-rose-500">{cb.lowestScore}</td>
                          <td className="px-4 py-3 font-bold text-emerald-600">{cb.passingCount}</td>
                          <td className="px-4 py-3 font-bold text-rose-500">{cb.remedialCount}</td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2">
                              <div className="flex-1 w-20 h-2 bg-slate-100 dark:bg-slate-700 rounded-full overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${
                                    cb.passingRatePct >= 80
                                      ? 'bg-emerald-500'
                                      : cb.passingRatePct >= 60
                                      ? 'bg-amber-500'
                                      : 'bg-rose-500'
                                  }`}
                                  style={{ width: `${cb.passingRatePct}%` }}
                                />
                              </div>
                              <span className="font-bold text-slate-700 dark:text-slate-300">
                                {cb.passingRatePct}%
                              </span>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-12 text-center text-slate-400 text-xs">
              <div className="max-w-md mx-auto flex flex-col items-center justify-center space-y-3">
                <div className="w-12 h-12 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 flex items-center justify-center">
                  <Info className="w-6 h-6 text-emerald-500 dark:text-emerald-400" />
                </div>
                <div className="font-bold text-slate-800 dark:text-slate-200 text-sm">
                  Belum Ada Data Respon Nilai Terhubung
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  Belum ada data nilai respons siswa yang disinkronkan untuk mata pelajaran <strong>{effectiveSubject?.name || 'ini'}</strong> pada wadah <strong>{activePackage?.title || 'ini'}</strong>.
                </p>
                {(() => {
                  const subItem = activePackage?.subjects?.find(s => s.subjectId === effectiveSubject?.id);
                  const matchedTo = effectiveTryouts.find(t => t.packageId === activePackage?.id && t.subjectId === effectiveSubject?.id);
                  const hasSheet = !!(subItem?.googleSheetUrl || matchedTo?.googleSheetUrl);

                  if (hasSheet && onSyncSubjectSheet && activePackage && effectiveSubject) {
                    return (
                      <div className="pt-2">
                        <button
                          type="button"
                          disabled={isSyncingDirect}
                          onClick={async () => {
                            setIsSyncingDirect(true);
                            try {
                              await onSyncSubjectSheet(activePackage, effectiveSubject.id);
                              onShowToast('Sinkronisasi respons siswa berhasil diproses.');
                            } catch (err: any) {
                              const sheetUrl = subItem?.googleSheetUrl || matchedTo?.googleSheetUrl || '';
                              setSyncErrorModal({
                                subjectName: effectiveSubject.name,
                                errorMsg: err.message || 'Gagal menarik data dari Google Spreadsheet.',
                                sheetUrl,
                              });
                              onShowToast(`Gagal sinkronisasi: ${err.message}`);
                            } finally {
                              setIsSyncingDirect(false);
                            }
                          }}
                          className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs inline-flex items-center gap-2 transition-all cursor-pointer disabled:opacity-60 shadow-sm"
                        >
                          <RefreshCw className={`w-4 h-4 ${isSyncingDirect ? 'animate-spin' : ''}`} />
                          <span>{isSyncingDirect ? 'Sedang Menarik Data...' : 'Tarik Respons Google Sheet Sekarang'}</span>
                        </button>
                      </div>
                    );
                  }
                  return (
                    <p className="text-[11px] text-slate-400 dark:text-slate-500">
                      Guru mata pelajaran dapat menautkan link Google Form atau Spreadsheet pada tab <strong>Wadah &amp; Bank Soal SAT/SAS</strong> untuk menampilkan analisis secara realtime.
                    </p>
                  );
                })()}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── KONTEN SUB-TAB 2: ANALISIS BUTIR SOAL & PSIKOMETRI (PERSIS TRY OUT) ── */}
      {subTab === 'PSYCHOMETRICS' && (
        <div className="space-y-6">
          {/* 1. Critical Pedagogical Disclaimer Banner */}
          <div className="bg-amber-50 dark:bg-amber-950/40 border-l-4 border-amber-500 p-4 rounded-r-2xl shadow-xs flex items-start space-x-3 transition-colors">
            <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 mt-0.5 flex-shrink-0" />
            <div>
              <h4 className="text-xs font-bold text-amber-900 dark:text-amber-200 uppercase tracking-wider">
                Pedoman Interpretasi Status Butir Soal (Pedagogical Rule)
              </h4>
              <p className="text-xs text-amber-800 dark:text-amber-300 mt-1 leading-relaxed">
                {AnalyticsService.PEDAGOGICAL_DISCLAIMER}
              </p>
            </div>
          </div>

          {/* 2. Header & Filter Controls */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-3 transition-colors">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-emerald-600" />
                <span>Analisis Butir Soal &amp; Pilihan Pengecoh ({activePackage?.assessmentType || 'SAS/SAT'})</span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Rekapitulasi jumlah siswa menjawab benar, salah, kosong, tingkat kesukaran (p), daya pembeda (D), dan sebaran opsi A/B/C/D/E.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-500 dark:text-slate-400 font-medium">Wadah:</span>
              <select
                value={activePackage?.id || ''}
                onChange={e => onSelectPackageId(e.target.value)}
                className="bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1 text-slate-800 dark:text-slate-200 font-semibold focus:outline-hidden"
              >
                {effectivePackages.map(p => (
                  <option key={p.id} value={p.id}>
                    [{p.assessmentType}] {p.title}
                  </option>
                ))}
              </select>

              <div className="flex items-center space-x-1.5 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 rounded-lg px-2.5 py-1 text-emerald-900 dark:text-emerald-200 font-bold ml-1">
                <BookOpen className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{effectiveSubject?.name || 'Mata Pelajaran'}</span>
              </div>

              <span className="text-slate-500 dark:text-slate-400 font-medium ml-2">Kelas / Rombel:</span>
              <select
                value={psychometricsClassFilter}
                onChange={e => setPsychometricsClassFilter(e.target.value)}
                className="bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1 text-slate-800 dark:text-slate-200 font-semibold focus:outline-hidden"
              >
                <option value="ALL">Semua Kelas Target ({targetClassesForPackage.length} Kelas)</option>
                {targetClassesForPackage.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={questionAnalysisResults.length === 0}
                onClick={handleExportItemAnalysisExcel}
                className={`ml-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-3 py-1.5 rounded-lg flex items-center space-x-1.5 transition-colors shadow-2xs ${
                  questionAnalysisResults.length === 0 ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                }`}
              >
                <Download className="w-3.5 h-3.5" />
                <span>Unduh Excel</span>
              </button>
            </div>
          </div>

          {questionAnalysisResults.length > 0 ? (
            <>
              {/* 3. Psychometric Metric Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-2xs transition-colors">
                  <span className="text-slate-400 dark:text-slate-500 block mb-1">Total Butir Soal</span>
                  <span className="text-xl font-bold text-slate-900 dark:text-slate-100 font-mono">
                    {questionAnalysisResults.length} Soal
                  </span>
                </div>
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-2xs transition-colors">
                  <span className="text-slate-400 dark:text-slate-500 block mb-1">Rata-Rata Daya Pembeda (D)</span>
                  <span className="text-xl font-bold text-emerald-600 dark:text-emerald-400 font-mono">
                    {(
                      questionAnalysisResults.reduce((acc, q) => acc + (q.discriminationIndex || 0), 0) /
                      questionAnalysisResults.length
                    ).toFixed(2)}
                  </span>
                </div>
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-2xs transition-colors">
                  <span className="text-slate-400 dark:text-slate-500 block mb-1">Soal Layak (Valid)</span>
                  <span className="text-xl font-bold text-emerald-700 dark:text-emerald-400 font-mono">
                    {questionAnalysisResults.filter(q => q.reviewRecommendation === 'Good / Valid Question').length} Soal
                  </span>
                </div>
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-2xs transition-colors">
                  <span className="text-slate-400 dark:text-slate-500 block mb-1">Perlu Tinjauan (Needs Review)</span>
                  <span className="text-xl font-bold text-amber-600 dark:text-amber-400 font-mono">
                    {questionAnalysisResults.filter(q => q.reviewRecommendation === 'Needs Review').length} Soal
                  </span>
                </div>
              </div>

              {/* 4. Grafik Tingkat Kesukaran (P-Value) */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 shadow-xs space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <BarChart3 className="w-4 h-4 text-emerald-600" />
                      <span>Distribusi Tingkat Kesukaran (P-Value) per Butir Soal</span>
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Batang merah (&lt; 40% benar) menandakan soal sulit. Batang hijau (&gt; 60% benar) menunjukkan soal mudah.
                    </p>
                  </div>
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    Total {questionAnalysisResults.length} Butir Soal
                  </span>
                </div>

                <div className="h-[260px] w-full pt-2">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={questionAnalysisResults} margin={{ top: 10, right: 10, left: -20, bottom: 10 }}>
                      <XAxis dataKey="questionNumber" tick={{ fontSize: 11, fontWeight: 600 }} />
                      <YAxis domain={[0, 1]} tick={{ fontSize: 11 }} tickFormatter={v => `${Math.round(v * 100)}%`} />
                      <Tooltip
                        formatter={(val: any, _name: any, props: any) => [
                          `${Math.round(Number(val) * 100)}% Benar (${props.payload.correctCount}/${props.payload.totalRespondents} siswa)`,
                          `Soal No. ${props.payload.questionNumber} - ${props.payload.informativeStatus}`,
                        ]}
                      />
                      <ReferenceLine
                        y={0.4}
                        stroke="#ef4444"
                        strokeDasharray="3 3"
                        label={{ value: 'Batas Sulit (40%)', position: 'top', fill: '#ef4444', fontSize: 10 }}
                      />
                      <Bar dataKey="difficultyIndex" radius={[4, 4, 0, 0]}>
                        {questionAnalysisResults.map((entry, idx) => (
                          <Cell
                            key={`cell-${idx}`}
                            fill={entry.difficultyIndex >= 0.6 ? '#10b981' : entry.difficultyIndex >= 0.4 ? '#f59e0b' : '#ef4444'}
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* 5. Detailed Question Psychometrics Table (Struktur Persis Try Out) */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 shadow-xs space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <HelpCircle className="w-4 h-4 text-indigo-600" />
                    <span>Tabel Detail Analisis Butir Soal &amp; Pilihan Pengecoh</span>
                  </h3>
                  <span className="text-xs text-slate-400">
                    {questionAnalysisResults.length} Butir Soal
                  </span>
                </div>

                <div className="overflow-auto max-h-[540px] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs scrollbar-thin">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 z-20 bg-slate-100 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 font-bold shadow-xs">
                      <tr>
                        <th className="py-2.5 px-3 w-12 text-center">No</th>
                        <th className="py-2.5 px-3 w-28">Kode Soal</th>
                        <th className="py-2.5 px-3">Teks Ringkas &amp; Kunci</th>
                        <th className="py-2.5 px-3 w-44 text-center">Rekap Jawaban Siswa</th>
                        <th className="py-2.5 px-3 w-28 text-center">Kesukaran (p)</th>
                        <th className="py-2.5 px-3 w-32 text-center">Daya Pembeda (D)</th>
                        <th className="py-2.5 px-3 w-48 text-center">Sebaran Pilihan (A/B/C/D/E)</th>
                        <th className="py-2.5 px-3 w-36 text-center">Status Soal</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {questionAnalysisResults.map((qa, idx) => (
                        <tr key={qa.questionId || idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                          <td className="py-3 px-3 text-center font-bold text-slate-500 dark:text-slate-400">
                            {qa.questionNumber || idx + 1}
                          </td>
                          <td className="py-3 px-3 font-mono font-bold text-indigo-700 dark:text-indigo-400">
                            {qa.uniqueCode}
                          </td>
                          <td className="py-3 px-3">
                            <div className="text-slate-900 dark:text-slate-100 font-medium line-clamp-1">{qa.questionText}</div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                              <span>Kunci Jawaban Sah:</span>
                              <span className="text-emerald-700 dark:text-emerald-400 font-mono font-bold bg-emerald-50 dark:bg-emerald-950/60 px-1 py-0.2 rounded border border-emerald-200 dark:border-emerald-800">
                                {qa.correctAnswer}
                              </span>
                              {(() => {
                                const keyOptText = (qa as any).options?.find((o: any) => o.key === qa.correctAnswer.toUpperCase())?.text;
                                if (keyOptText && !keyOptText.toLowerCase().startsWith('pilihan')) {
                                  return (
                                    <span className="text-slate-600 dark:text-slate-400 truncate max-w-[220px]" title={keyOptText}>
                                      ({keyOptText})
                                    </span>
                                  );
                                }
                                return null;
                              })()}
                            </div>
                          </td>
                          <td className="py-3 px-3 text-center">
                            <div className="flex items-center justify-center space-x-1.5 text-[11px] font-mono font-bold">
                              <span
                                className="bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 px-2 py-0.5 rounded border border-emerald-200 dark:border-emerald-800"
                                title={`Benar: ${qa.correctPercentage}%`}
                              >
                                {qa.correctCount} Benar
                              </span>
                              <span
                                className="bg-rose-100 dark:bg-rose-950 text-rose-800 dark:text-rose-300 px-2 py-0.5 rounded border border-rose-200 dark:border-rose-800"
                                title={`Salah: ${qa.incorrectPercentage}%`}
                              >
                                {qa.incorrectCount} Salah
                              </span>
                              {qa.unansweredCount > 0 && (
                                <span
                                  className="bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800"
                                  title={`Kosong: ${qa.unansweredPercentage}%`}
                                >
                                  {qa.unansweredCount} Kosong
                                </span>
                              )}
                            </div>
                            <div className="text-[9px] text-slate-400 mt-1 font-mono">
                              Total Responden: {qa.totalRespondents} Siswa
                            </div>
                          </td>
                          <td className="py-3 px-3 text-center">
                            <div className="flex flex-col items-center gap-1">
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                                  {qa.difficultyIndex.toFixed(2)}
                                </span>
                                <span
                                  className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${
                                    qa.informativeStatus === 'Easy'
                                      ? 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300'
                                      : qa.informativeStatus === 'Difficult'
                                      ? 'bg-rose-100 dark:bg-rose-950 text-rose-800 dark:text-rose-300'
                                      : 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300'
                                  }`}
                                >
                                  {qa.informativeStatus === 'Easy' ? 'Mudah' : qa.informativeStatus === 'Difficult' ? 'Sukar' : 'Sedang'}
                                </span>
                              </div>
                              <div className="w-16 bg-slate-100 dark:bg-slate-800 h-1.5 rounded-full overflow-hidden">
                                <div
                                  className={`h-full ${
                                    qa.difficultyIndex >= 0.70
                                      ? 'bg-blue-500'
                                      : qa.difficultyIndex >= 0.30
                                      ? 'bg-emerald-500'
                                      : 'bg-rose-500'
                                  }`}
                                  style={{ width: `${Math.max(10, Math.min(100, qa.difficultyIndex * 100))}%` }}
                                ></div>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-3 text-center">
                            <div className="flex flex-col items-center gap-1">
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                                  {qa.discriminationIndex.toFixed(2)}
                                </span>
                                <span
                                  className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${
                                    qa.discriminationStatus === 'Good Discrimination'
                                      ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300'
                                      : qa.discriminationStatus === 'Moderate Discrimination'
                                      ? 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300'
                                      : 'bg-rose-100 dark:bg-rose-950 text-rose-800 dark:text-rose-300'
                                  }`}
                                >
                                  {qa.discriminationStatus === 'Good Discrimination'
                                    ? 'Baik'
                                    : qa.discriminationStatus === 'Moderate Discrimination'
                                    ? 'Cukup'
                                    : 'Jelek'}
                                </span>
                              </div>
                              <div className="w-16 bg-slate-100 dark:bg-slate-800 h-1.5 rounded-full overflow-hidden">
                                <div
                                  className={`h-full ${
                                    qa.discriminationIndex >= 0.40
                                      ? 'bg-emerald-500'
                                      : qa.discriminationIndex >= 0.20
                                      ? 'bg-amber-500'
                                      : 'bg-rose-500'
                                  }`}
                                  style={{ width: `${Math.max(10, Math.min(100, Math.max(0, qa.discriminationIndex) * 100))}%` }}
                                ></div>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-3 text-center font-mono text-[10px]">
                            <div className="flex items-center justify-center space-x-1">
                              {(() => {
                                const opts = Array.isArray((qa as any).options) ? (qa as any).options : [];
                                const optA = opts.find((o: any) => o.key === 'A')?.text?.trim().toUpperCase() || '';
                                const optB = opts.find((o: any) => o.key === 'B')?.text?.trim().toUpperCase() || '';
                                const isBoolA = ['BENAR', 'TRUE', 'YA', 'SETUJU'].includes(optA);
                                const isBoolB = ['SALAH', 'FALSE', 'TIDAK', 'TIDAK SETUJU'].includes(optB);

                                const isPureTrueFalse =
                                  Boolean((opts.length === 2 && isBoolA && isBoolB) ||
                                  /(?:\[\s*pernya?taan|soal\s*benar|benar\s*(?:atau|\/)\s*salah|true\s*(?:or|\/)\s*false)/i.test((qa as any).questionText || '') ||
                                  (isBoolA && isBoolB));

                                let renderKeys: string[] = ['A', 'B', 'C', 'D'];
                                if (isPureTrueFalse) {
                                  renderKeys = ['A', 'B'];
                                } else {
                                  const validKeys = (Array.isArray((qa as any).options) && (qa as any).options.length > 0)
                                    ? (qa as any).options.map((o: any) => o.key.toUpperCase()).filter((k: string) => ['A', 'B', 'C', 'D', 'E'].includes(k))
                                    : ['A', 'B', 'C', 'D'];

                                  const cleanKeyStr = (qa.correctAnswer || '').replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim().toUpperCase();
                                  const isExplicitKeyE = cleanKeyStr === 'E' || /^[E][\.\)\:\-\s]/.test(cleanKeyStr) || cleanKeyStr.split(',').map(s => s.trim()).includes('E');
                                  const hasEvidenceOfOptionE =
                                    isExplicitKeyE ||
                                    ((qa.distractorStats?.['E']?.count || 0) > 0 && validKeys.includes('E') && (Array.isArray((qa as any).options) && (qa as any).options.some((o: any) => o.key.toUpperCase() === 'E' && o.text && !o.text.toLowerCase().startsWith('pilihan') && !['CAMPURAN', 'DIAFAN', 'MODERN', '6 CM', 'IBU', 'PAGI HARI'].includes(o.text.trim().toUpperCase()))));

                                  renderKeys = hasEvidenceOfOptionE ? ['A', 'B', 'C', 'D', 'E'] : ['A', 'B', 'C', 'D'];
                                }

                                return renderKeys.map((opt: string) => {
                                  const stat = qa.distractorStats?.[opt];
                                  const isKey = (qa.correctAnswer || '').split(',').map(s => s.trim().toUpperCase()).includes(opt);
                                  const optText = (qa as any).options?.find((o: any) => o.key === opt)?.text;
                                  const hasText = optText && !optText.toLowerCase().startsWith('pilihan');
                                  return (
                                    <span
                                      key={opt}
                                      className={`px-1 py-0.5 rounded cursor-help transition-all ${
                                        isKey
                                          ? 'bg-emerald-200 dark:bg-emerald-900/80 text-emerald-950 dark:text-emerald-100 font-bold border border-emerald-400 dark:border-emerald-700'
                                          : stat?.isMisleading
                                          ? 'bg-rose-200 dark:bg-rose-900/80 text-rose-950 dark:text-rose-100 font-bold border border-rose-400 dark:border-rose-700'
                                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                                      }`}
                                      title={
                                        hasText
                                          ? `${opt} (${optText}): ${stat?.count || 0} pemilih (${stat?.percentage || 0}%)${
                                              isKey ? ' [KUNCI SAH]' : stat?.isMisleading ? ' [DISTRAKTOR MENYESATKAN]' : ''
                                            }`
                                          : `${opt}: ${stat?.count || 0} pemilih (${stat?.percentage || 0}%)${
                                              isKey ? ' [KUNCI SAH]' : stat?.isMisleading ? ' [DISTRAKTOR MENYESATKAN]' : ''
                                            }`
                                      }
                                    >
                                      {opt}:{stat?.count || 0}
                                    </span>
                                  );
                                });
                              })()}
                            </div>
                            {qa.distractorStats.KOSONG?.count > 0 && (
                              <div className="text-[9px] text-amber-700 dark:text-amber-400 mt-0.5">
                                Kosong: {qa.distractorStats.KOSONG.count}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3 text-center">
                            <span
                              className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded ${
                                qa.reviewRecommendation === 'Needs Review'
                                  ? 'bg-amber-100 dark:bg-amber-950 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-800'
                                  : 'bg-emerald-100 dark:bg-emerald-950 text-emerald-900 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                              }`}
                            >
                              {qa.reviewRecommendation === 'Needs Review' ? 'Perlu Tinjauan' : 'Soal Layak'}
                            </span>
                            {qa.reviewReasons && qa.reviewReasons.length > 0 && (
                              <div className="text-[9px] text-amber-700 dark:text-amber-400 mt-1 max-w-[140px] mx-auto truncate" title={qa.reviewReasons.join(' | ')}>
                                {qa.reviewReasons[0]}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-12 text-center text-slate-400 text-xs">
              <div className="max-w-md mx-auto flex flex-col items-center justify-center space-y-2">
                <div className="w-10 h-10 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 flex items-center justify-center">
                  <Info className="w-5 h-5 text-emerald-500 dark:text-emerald-400" />
                </div>
                <div className="font-bold text-slate-800 dark:text-slate-200 text-sm">
                  Belum Ada Data Butir Soal Terhubung
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  Belum ada data butir soal atau lembar jawaban siswa yang disinkronkan untuk wadah {activePackage?.title || 'ini'} pada mata pelajaran {activeSubject?.name || 'ini'}. Silakan hubungkan Google Form / Spreadsheet pada menu Asesmen Sumatif.
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── KONTEN SUB-TAB 3: REKAPITULASI NILAI SIAP RAPOR ── */}
      {subTab === 'REKAP_RAPOR' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 shadow-xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                <span>Rekapitulasi Nilai Asesmen Siap Rapor</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Daftar nilai murni 0–100 siswa per rombel lengkap dengan status ketuntasan KKM (KKTP) siap ekspor.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleExportScoresExcel(classFilter)}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold flex items-center gap-2 cursor-pointer transition-colors shadow-xs shrink-0"
                title="Unduh Rekapitulasi Nilai Siswa ke Excel (.xlsx) rapi & siap edit"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Unduh Nilai Excel (.xlsx)</span>
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                className="px-3 py-2 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
                title="Ekspor cadangan format CSV"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-slate-500" />
                <span>CSV</span>
              </button>
            </div>
          </div>

          {/* Filter Bar Interaktif: Rombel Target & Status KKTP */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 bg-slate-50 dark:bg-slate-800/60 rounded-2xl text-xs">
            <div>
              <label className="text-slate-500 font-semibold block mb-1">Filter Rombel / Kelas:</label>
              <select
                value={classFilter}
                onChange={e => setClassFilter(e.target.value)}
                className="w-full px-3 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl font-bold text-slate-800 dark:text-slate-200 cursor-pointer"
              >
                <option value="ALL">Semua Kelas Target Wadah ({targetClassesForPackage.length} Kelas)</option>
                {targetClassesForPackage.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-slate-500 font-semibold block mb-1">Status Ketuntasan KKM (KKTP):</label>
              <select
                value={kktpStatusFilter}
                onChange={e => setKktpStatusFilter(e.target.value as any)}
                className="w-full px-3 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl font-bold text-slate-800 dark:text-slate-200 cursor-pointer"
              >
                <option value="ALL">Semua Status (Tuntas &amp; Remedial)</option>
                <option value="TUNTAS">Hanya Tuntas (≥ {analytics?.passingGrade || effectiveSubject?.passingGrade || 75})</option>
                <option value="REMEDIAL">Hanya Perlu Remedial (&lt; {analytics?.passingGrade || effectiveSubject?.passingGrade || 75})</option>
              </select>
            </div>

            <div>
              <label className="text-slate-500 font-semibold block mb-1">Cari Nama Siswa / NISN:</label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={searchStudent}
                  onChange={e => setSearchStudent(e.target.value)}
                  placeholder="Ketik nama atau NISN..."
                  className="w-full pl-8 pr-3 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200"
                />
              </div>
            </div>
          </div>

          {/* Indikator Jumlah Data Terfilter */}
          <div className="flex items-center justify-between text-xs text-slate-500 font-medium px-1">
            <span>
              Menampilkan <strong>{filteredStudentRankings.length}</strong> dari <strong>{analytics?.studentCount || 0}</strong> siswa terdata
            </span>
            {(classFilter !== 'ALL' || kktpStatusFilter !== 'ALL' || searchStudent.trim()) && (
              <button
                type="button"
                onClick={() => {
                  setClassFilter('ALL');
                  setKktpStatusFilter('ALL');
                  setSearchStudent('');
                }}
                className="text-emerald-600 dark:text-emerald-400 font-bold hover:underline cursor-pointer"
              >
                Reset Semua Filter
              </button>
            )}
          </div>

          {/* Tabel Nilai Siswa Siap Rapor */}
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold uppercase tracking-wider">
                <tr>
                  <th className="px-4 py-3 rounded-l-xl w-16 text-center">Rank</th>
                  <th className="px-4 py-3">NISN</th>
                  <th className="px-4 py-3">Nama Lengkap Siswa</th>
                  <th className="px-4 py-3">Kelas</th>
                  <th className="px-4 py-3">Nilai Murni (0–100)</th>
                  <th className="px-4 py-3 rounded-r-xl">Status KKM (KKTP)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredStudentRankings.length > 0 ? (
                  filteredStudentRankings.map(s => (
                    <tr key={s.studentId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                      <td className="px-4 py-3 text-center font-bold text-slate-400">
                        #{s.rank}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-500">{s.nisn || '-'}</td>
                      <td className="px-4 py-3 font-bold text-slate-900 dark:text-slate-100">
                        {s.studentName}
                      </td>
                      <td className="px-4 py-3 font-semibold text-slate-600 dark:text-slate-300">
                        {s.className}
                      </td>
                      <td className="px-4 py-3 font-black text-indigo-600 dark:text-indigo-400 text-sm">
                        {s.score}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2.5 py-1 rounded-lg font-bold text-[11px] inline-flex items-center gap-1 ${
                            s.isPassed
                              ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                              : 'bg-rose-50 dark:bg-rose-950 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                          }`}
                        >
                          {s.isPassed ? (
                            <>
                              <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                              <span>TUNTAS</span>
                            </>
                          ) : (
                            <>
                              <AlertTriangle className="w-3 h-3 text-rose-600" />
                              <span>REMEDIAL</span>
                            </>
                          )}
                        </span>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                      Tidak ada data siswa yang cocok dengan filter yang dipilih.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── MODAL PANDUAN PENYELESAIAN ERROR TARIK DATA GOOGLE SHEET ── */}
      {syncErrorModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-lg w-full shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div className="flex-1">
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Gagal Menarik Respons Google Spreadsheet
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Mata Pelajaran: <strong>{syncErrorModal.subjectName}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSyncErrorModal(null)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3.5 bg-rose-50 dark:bg-rose-950/30 rounded-2xl border border-rose-200 dark:border-rose-900 text-xs text-rose-800 dark:text-rose-300 whitespace-pre-line leading-relaxed max-h-64 overflow-y-auto">
              {syncErrorModal.errorMsg}
            </div>

            <div className="flex flex-col sm:flex-row items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              {syncErrorModal.sheetUrl && (
                <a
                  href={syncErrorModal.sheetUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="w-full sm:w-auto px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors shadow-sm"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Buka Sheet &amp; Ubah Akses Share</span>
                </a>
              )}
              <button
                type="button"
                onClick={() => setSyncErrorModal(null)}
                className="w-full sm:w-auto px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-semibold cursor-pointer transition-colors"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
