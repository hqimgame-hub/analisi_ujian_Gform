import React, { useState, useEffect } from 'react';
import {
  FolderKanban, Plus, Search, Filter, CheckCircle2, AlertCircle,
  Calendar, School, BookOpen, Link as LinkIcon, ExternalLink,
  Edit2, Trash2, Check, X, ChevronRight, ChevronDown, Sparkles,
  Clock, FileSpreadsheet, Layers, ShieldCheck, UserCheck, Copy, LogIn, Users,
  Eye, EyeOff, AlertTriangle
} from 'lucide-react';
import {
  ExamPackage, ExamPackageSubject, ClassRoom, Subject,
  AcademicYear, TryoutStatus, AssessmentType, Teacher, User, Tryout
} from '../../types/database';
import { DatabaseService } from '../../services/database';
import { authService } from '../../services/auth';
import { generateUuid } from '../../utils/idUtils';
import { SubjectEnrollmentModal } from './SubjectEnrollmentModal';

interface ExamPackagesSectionProps {
  dbService: DatabaseService;
  classes: ClassRoom[];
  subjects: Subject[];
  academicYears: AcademicYear[];
  currentUser: any;
  onNavigate?: (path: string) => void;
  onShowToast: (msg: string) => void;
  onOpenGFormGuide?: () => void;
}

export const ExamPackagesSection: React.FC<ExamPackagesSectionProps> = ({
  dbService,
  classes,
  subjects,
  academicYears,
  currentUser,
  onNavigate,
  onShowToast,
  onOpenGFormGuide
}) => {
  const [packages, setPackages] = useState<ExamPackage[]>(() => dbService.getExamPackages());
  const [, setSyncTick] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | TryoutStatus>('ALL');
  const [selectedPackage, setSelectedPackage] = useState<ExamPackage | null>(null);
  const [adminSubFilter, setAdminSubFilter] = useState<'ALL' | 'FILLED' | 'UNFILLED'>('ALL');

  // Modal State for Create/Edit Package
  const [showPackageModal, setShowPackageModal] = useState(false);
  const [editingPackageId, setEditingPackageId] = useState<string | null>(null);

  // Form Fields
  const [formTitle, setFormTitle] = useState('');
  const [formCode, setFormCode] = useState('');
  const [formType, setFormType] = useState<AssessmentType>('TRYOUT');
  const [formAcademicYearId, setFormAcademicYearId] = useState(
    academicYears.find(a => a.isActive)?.id || academicYears[0]?.id || ''
  );
  const [formStartDate, setFormStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [formEndDate, setFormEndDate] = useState(
    new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
  );
  const [formDescription, setFormDescription] = useState('');
  const [formTargetClassIds, setFormTargetClassIds] = useState<string[]>([]);
  const [formSubjectIds, setFormSubjectIds] = useState<string[]>([]);
  const [formShowInStudentPortal, setFormShowInStudentPortal] = useState(true);
  const [formStudentVisibleGrades, setFormStudentVisibleGrades] = useState<string[]>([]);

  // Quick Orphan Tryout Assignment State
  const [showOrphanTryoutsPanel, setShowOrphanTryoutsPanel] = useState(false);
  const [assignTargetByTryout, setAssignTargetByTryout] = useState<Record<string, string>>({});

  // Sub-Modal: Quick Input Spreadsheet Link for a Subject inside the package
  const [editingSubjectItem, setEditingSubjectItem] = useState<{
    pkgId: string;
    subjectId: string;
    subjectName: string;
    sheetUrl: string;
    formUrl: string;
  } | null>(null);

  // Sub-Modal: Setting Peserta Mapel Spesifik (Agama/Peminatan)
  const [enrollmentTargetSubj, setEnrollmentTargetSubj] = useState<{
    package: ExamPackage;
    subjectItem: ExamPackageSubject;
    subjectName: string;
    subjectCode: string;
  } | null>(null);

  const handleImpersonateTeacherForSubj = (teacher: Teacher) => {
    const allUsers = dbService.getState().users || [];
    const userObj = allUsers.find(u => u.id === teacher.userId || (teacher.email && u.email.toLowerCase() === teacher.email.toLowerCase()));
    const isWali = teacher.isWaliKelas || classes.some(c => c.homeRoomTeacherId === teacher.id || c.id === teacher.homeRoomClassId);
    const targetUser: User = userObj || {
      id: teacher.userId || `u-${teacher.id}`,
      email: teacher.email || `${teacher.nip}@sekolah.id`,
      role: isWali ? 'WALI_KELAS' : 'GURU',
      name: teacher.name,
      createdAt: new Date().toISOString(),
    };

    authService.impersonateUser(targetUser);
    onShowToast(`Beralih ke dashboard ${teacher.name} (${teacher.nip}).`);
    if (onNavigate) {
      onNavigate(isWali ? '/wali-kelas' : '/guru');
    } else {
      window.location.href = isWali ? '/wali-kelas' : '/guru';
    }
  };

  const refreshData = () => {
    const pkgs = dbService.getExamPackages();
    setPackages([...pkgs]);
    setSyncTick(t => t + 1);
    if (selectedPackage) {
      const updated = pkgs.find(p => p.id === selectedPackage.id) || null;
      setSelectedPackage(updated);
    }
  };

  useEffect(() => {
    refreshData();
    return dbService.subscribe(refreshData);
  }, []);

  // Group classes by gradeLevel (e.g. 7, 8, 9 or X, XI, XII)
  const availableGrades = Array.from(new Set(classes.map(c => c.gradeLevel))).sort();

  const generateSmartCode = (type: AssessmentType, targetClassIdsList: string[]) => {
    const grades = Array.from(
      new Set(
        classes
          .filter(c => targetClassIdsList.includes(c.id))
          .map(c => c.gradeLevel)
      )
    ).sort();
    const gradeStr = grades.length > 0 ? grades.join('') : '';
    const prefix = type === 'SAT' ? 'SAT' : type === 'SAS' ? 'SAS' : 'TO';
    const rand = Date.now().toString().slice(-4);
    if (gradeStr) {
      return `${prefix}-KLS${gradeStr}-${rand}`;
    }
    return `${prefix}-${rand}`;
  };

  const getGradesForClassIds = (classIdsList: string[]) =>
    Array.from(
      new Set(classes.filter(c => classIdsList.includes(c.id)).map(c => c.gradeLevel))
    ).sort();

  const syncVisibleGradesForTargetClasses = (prevClassIds: string[], nextClassIds: string[]) => {
    const prevGrades = new Set(getGradesForClassIds(prevClassIds));
    const nextGrades = getGradesForClassIds(nextClassIds);
    setFormStudentVisibleGrades(curr => {
      const kept = curr.filter(g => nextGrades.includes(g));
      const newlyAdded = nextGrades.filter(g => !prevGrades.has(g));
      return Array.from(new Set([...kept, ...newlyAdded])).sort();
    });
  };

  const handleOpenCreateModal = () => {
    setEditingPackageId(null);
    setFormTitle('');
    setFormCode(`TO-${Date.now().toString().slice(-4)}`);
    setFormType('TRYOUT');
    setFormAcademicYearId(academicYears.find(a => a.isActive)?.id || academicYears[0]?.id || '');
    setFormStartDate(new Date().toISOString().slice(0, 10));
    setFormEndDate(new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));
    setFormDescription('');
    setFormTargetClassIds([]);
    setFormSubjectIds(subjects.slice(0, 4).map(s => s.id));
    setFormShowInStudentPortal(true);
    setFormStudentVisibleGrades([]);
    setShowPackageModal(true);
  };

  const handleOpenEditModal = (pkg: ExamPackage) => {
    setEditingPackageId(pkg.id);
    setFormTitle(pkg.title);
    setFormCode(pkg.code);
    setFormType(pkg.assessmentType);
    setFormAcademicYearId(pkg.academicYearId);
    setFormStartDate(pkg.startDate ? pkg.startDate.slice(0, 10) : '');
    setFormEndDate(pkg.endDate ? pkg.endDate.slice(0, 10) : '');
    setFormDescription(pkg.description || '');
    setFormTargetClassIds(pkg.targetClassIds || []);
    setFormSubjectIds(pkg.subjects.map(s => s.subjectId));
    const pkgGrades =
      pkg.targetGrades && pkg.targetGrades.length > 0
        ? pkg.targetGrades
        : getGradesForClassIds(pkg.targetClassIds || []);
    setFormShowInStudentPortal(pkg.showInStudentPortal !== false);
    setFormStudentVisibleGrades(
      Array.isArray(pkg.studentVisibleGrades) ? pkg.studentVisibleGrades : pkgGrades
    );
    setShowPackageModal(true);
  };

  // Quick Select Helper: Select all classes of a specific grade
  const handleToggleGradeClasses = (grade: string) => {
    const classIdsInGrade = classes.filter(c => c.gradeLevel === grade).map(c => c.id);
    const allSelected = classIdsInGrade.every(id => formTargetClassIds.includes(id));

    const nextClassIds = allSelected
      ? formTargetClassIds.filter(id => !classIdsInGrade.includes(id))
      : Array.from(new Set([...formTargetClassIds, ...classIdsInGrade]));
    setFormTargetClassIds(nextClassIds);
    syncVisibleGradesForTargetClasses(formTargetClassIds, nextClassIds);
  };

  const handleToggleSingleClass = (classId: string) => {
    const nextClassIds = formTargetClassIds.includes(classId)
      ? formTargetClassIds.filter(id => id !== classId)
      : [...formTargetClassIds, classId];
    setFormTargetClassIds(nextClassIds);
    syncVisibleGradesForTargetClasses(formTargetClassIds, nextClassIds);
  };

  const handleSelectAllClasses = () => {
    const nextClassIds = formTargetClassIds.length === classes.length ? [] : classes.map(c => c.id);
    setFormTargetClassIds(nextClassIds);
    syncVisibleGradesForTargetClasses(formTargetClassIds, nextClassIds);
  };

  const handleToggleFormVisibleGrade = (grade: string) => {
    setFormStudentVisibleGrades(prev =>
      prev.includes(grade) ? prev.filter(g => g !== grade) : [...prev, grade].sort()
    );
  };

  const handleToggleSubject = (subjectId: string) => {
    setFormSubjectIds(prev =>
      prev.includes(subjectId) ? prev.filter(id => id !== subjectId) : [...prev, subjectId]
    );
  };

  const handleSelectAllSubjects = () => {
    if (formSubjectIds.length === subjects.length) {
      setFormSubjectIds([]);
    } else {
      setFormSubjectIds(subjects.map(s => s.id));
    }
  };

  const handleSavePackage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formTitle.trim()) {
      alert('Nama Paket Ujian wajib diisi.');
      return;
    }
    const cleanCode = formCode.trim().toUpperCase();
    if (!cleanCode) {
      alert('Kode Paket Ujian wajib diisi.');
      return;
    }
    const duplicatePkg = packages.find(
      p => p.code.toUpperCase() === cleanCode && p.id !== editingPackageId
    );
    if (duplicatePkg) {
      alert(`Kode Paket '${cleanCode}' sudah digunakan oleh paket '${duplicatePkg.title}'. Harap gunakan kode unik agar tidak terjadi bentrok data antar jenjang.`);
      return;
    }
    if (formTargetClassIds.length === 0) {
      alert('Harap pilih minimal 1 kelas target.');
      return;
    }
    if (formSubjectIds.length === 0) {
      alert('Harap pilih minimal 1 mata pelajaran.');
      return;
    }

    // Determine target grades automatically based on selected classes
    const targetGrades = Array.from(
      new Set(
        classes
          .filter(c => formTargetClassIds.includes(c.id))
          .map(c => c.gradeLevel)
      )
    ).sort();

    const filteredVisibleGrades = formStudentVisibleGrades.filter(g => targetGrades.includes(g));
    const normalizedVisibleGrades =
      formShowInStudentPortal && targetGrades.length > 0 && targetGrades.every(g => filteredVisibleGrades.includes(g))
        ? undefined
        : filteredVisibleGrades;

    const now = new Date().toISOString();

    if (editingPackageId) {
      const existing = packages.find(p => p.id === editingPackageId);
      if (!existing) return;

      // Preserve existing subject links if subject is still selected
      const updatedSubjects: ExamPackageSubject[] = formSubjectIds.map(subId => {
        const subj = subjects.find(s => s.id === subId);
        const adminKKM = subj?.passingGrade || 75;
        const found = existing.subjects.find(s => s.subjectId === subId);
        if (found) {
          return {
            ...found,
            passingGrade: adminKKM,
          };
        }
        return {
          id: generateUuid(),
          packageId: existing.id,
          subjectId: subId,
          totalQuestions: 40,
          passingGrade: adminKKM,
          syncStatus: 'PENDING',
          updatedAt: now
        };
      });

      const updatedPkg: ExamPackage = {
        ...existing,
        title: formTitle.trim(),
        code: formCode.trim().toUpperCase(),
        assessmentType: formType,
        academicYearId: formAcademicYearId,
        targetGrades,
        targetClassIds: formTargetClassIds,
        showInStudentPortal: formShowInStudentPortal,
        studentVisibleGrades: normalizedVisibleGrades,
        startDate: new Date(formStartDate).toISOString(),
        endDate: new Date(formEndDate).toISOString(),
        description: formDescription.trim(),
        subjects: updatedSubjects,
        updatedAt: now
      };

      dbService.saveExamPackage(updatedPkg, currentUser);
      onShowToast(`Paket Ujian '${updatedPkg.title}' berhasil diperbarui.`);
    } else {
      const newPkgId = generateUuid();
      const newSubjects: ExamPackageSubject[] = formSubjectIds.map((subId) => {
        const subj = subjects.find(s => s.id === subId);
        const adminKKM = subj?.passingGrade || 75;
        return {
          id: generateUuid(),
          packageId: newPkgId,
          subjectId: subId,
          totalQuestions: 40,
          passingGrade: adminKKM,
          syncStatus: 'PENDING',
          updatedAt: now
        };
      });

      const newPkg: ExamPackage = {
        id: newPkgId,
        code: formCode.trim().toUpperCase(),
        title: formTitle.trim(),
        assessmentType: formType,
        academicYearId: formAcademicYearId,
        targetGrades,
        targetClassIds: formTargetClassIds,
        showInStudentPortal: formShowInStudentPortal,
        studentVisibleGrades: normalizedVisibleGrades,
        startDate: new Date(formStartDate).toISOString(),
        endDate: new Date(formEndDate).toISOString(),
        status: 'ACTIVE',
        description: formDescription.trim(),
        subjects: newSubjects,
        createdAt: now,
        updatedAt: now
      };

      dbService.saveExamPackage(newPkg, currentUser);
      onShowToast(`Paket Ujian baru '${newPkg.title}' berhasil dibuat!`);
    }

    setShowPackageModal(false);
    refreshData();
  };

  const handleToggleStudentPortalVisibility = (pkg: ExamPackage) => {
    const nextShow = pkg.showInStudentPortal === false;
    const pkgGrades =
      pkg.targetGrades && pkg.targetGrades.length > 0
        ? pkg.targetGrades
        : getGradesForClassIds(pkg.targetClassIds || []);
    const nextVisibleGrades =
      nextShow && Array.isArray(pkg.studentVisibleGrades) && pkg.studentVisibleGrades.length === 0
        ? pkgGrades
        : pkg.studentVisibleGrades;
    dbService.updateExamPackageStudentVisibility(pkg.id, nextShow, nextVisibleGrades, currentUser);
    onShowToast(
      nextShow
        ? `Wadah '${pkg.title}' sekarang DITAMPILKAN di Portal Siswa.`
        : `Wadah '${pkg.title}' sekarang DISEMBUNYIKAN dari Portal Siswa.`
    );
    refreshData();
  };

  const handleTogglePackageVisibleGrade = (pkg: ExamPackage, grade: string) => {
    const pkgGrades =
      pkg.targetGrades && pkg.targetGrades.length > 0
        ? pkg.targetGrades
        : getGradesForClassIds(pkg.targetClassIds || []);
    const currentGrades =
      pkg.showInStudentPortal === false
        ? []
        : Array.isArray(pkg.studentVisibleGrades)
        ? pkg.studentVisibleGrades
        : pkgGrades;

    const nextGrades = currentGrades.includes(grade)
      ? currentGrades.filter(g => g !== grade)
      : [...currentGrades, grade].sort();

    if (nextGrades.length === 0) {
      dbService.updateExamPackageStudentVisibility(pkg.id, false, [], currentUser);
      onShowToast(`Wadah '${pkg.title}' disembunyikan dari semua jenjang di Portal Siswa.`);
    } else {
      const normalized =
        pkgGrades.length > 0 && pkgGrades.every(g => nextGrades.includes(g)) ? undefined : nextGrades;
      dbService.updateExamPackageStudentVisibility(pkg.id, true, normalized, currentUser);
      onShowToast(`Portal Siswa untuk '${pkg.title}' diatur tampil pada Kelas ${nextGrades.join(', ')}.`);
    }
    refreshData();
  };

  const handleAssignOrphanTryout = (tryoutId: string) => {
    const targetPkgId = assignTargetByTryout[tryoutId] || packages[0]?.id;
    if (!targetPkgId) return;
    const pkg = packages.find(p => p.id === targetPkgId);
    dbService.assignTryoutToPackage(tryoutId, targetPkgId, currentUser);
    onShowToast(`Try Out berhasil dimasukkan ke wadah '${pkg?.title || targetPkgId}'.`);
    refreshData();
  };

  const handleDeletePackage = (pkg: ExamPackage) => {
    if (confirm(`Apakah Anda yakin ingin menghapus Paket Ujian '${pkg.title}'?`)) {
      dbService.deleteExamPackage(pkg.id, currentUser);
      onShowToast(`Paket Ujian '${pkg.title}' telah dihapus.`);
      if (selectedPackage?.id === pkg.id) {
        setSelectedPackage(null);
      }
      refreshData();
    }
  };

  const handleTogglePackageStatus = (pkg: ExamPackage) => {
    const nextStatus: TryoutStatus =
      pkg.status === 'ACTIVE' ? 'COMPLETED' : pkg.status === 'COMPLETED' ? 'DRAFT' : 'ACTIVE';
    dbService.updateExamPackageStatus(pkg.id, nextStatus, currentUser);
    onShowToast(`Status paket '${pkg.title}' diubah menjadi '${nextStatus}'.`);
    refreshData();
  };

  const handleSaveSpreadsheetLink = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSubjectItem) return;

    const cleanSheet = editingSubjectItem.sheetUrl.trim();
    const cleanForm = editingSubjectItem.formUrl.trim();
    const pkg = packages.find(p => p.id === editingSubjectItem.pkgId);
    const prevSubItem = pkg?.subjects.find(s => s.subjectId === editingSubjectItem.subjectId);
    const existingTryouts = dbService.getTryouts() || [];
    const matchTryout = pkg
      ? existingTryouts.find(t => t.packageId === pkg.id && t.subjectId === editingSubjectItem.subjectId)
      : undefined;

    const prevSheetUrl = (prevSubItem?.googleSheetUrl || matchTryout?.googleSheetUrl || '').trim();
    const isSheetChanged = prevSheetUrl !== cleanSheet;

    dbService.updateExamPackageSubject(
      editingSubjectItem.pkgId,
      editingSubjectItem.subjectId,
      {
        googleSheetUrl: cleanSheet,
        googleFormUrl: cleanForm,
        syncStatus: cleanSheet ? 'SYNCED' : 'PENDING'
      },
      currentUser
    );

    // Jika link spreadsheet diganti atau dihapus, bersihkan seluruh data respon/nilai lama agar data baru mulai kosong/bersih
    if (pkg && isSheetChanged) {
      dbService.clearPackageSubjectAssessmentData(
        pkg.id,
        editingSubjectItem.subjectId,
        currentUser,
        cleanSheet ? 'Mengganti link spreadsheet dari Paket Ujian' : 'Menghapus link spreadsheet dari Paket Ujian'
      );
    }

    // Sinkronkan atau buat Tryout pendukung dengan packageId terkait agar tersambung ke Analisis SAT/SAS
    if (pkg && (cleanSheet || matchTryout)) {
      const targetClassIds = pkg.targetClassIds || [];
      const subj = subjects.find(s => s.id === editingSubjectItem.subjectId);

      if (matchTryout) {
        dbService.updateTryout(
          matchTryout.id,
          {
            googleSheetUrl: cleanSheet || undefined,
            googleFormUrl: cleanForm || undefined,
            ...(isSheetChanged ? { selectedQuestionColumns: undefined, answerKey: undefined, duplicateSubmissions: undefined } : {}),
            title: `${pkg.title} - ${editingSubjectItem.subjectName}`,
            assessmentType: pkg.assessmentType,
            targetClassIds: targetClassIds.length > 0 ? targetClassIds : undefined,
          },
          currentUser
        );
      } else if (cleanSheet) {
        const newTo: Tryout = {
          id: generateUuid(),
          code: `${pkg.code}-${editingSubjectItem.subjectId.slice(-4).toUpperCase()}`,
          title: `${pkg.title} - ${editingSubjectItem.subjectName}`,
          academicYearId: pkg.academicYearId,
          packageId: pkg.id,
          assessmentType: pkg.assessmentType,
          subjectId: editingSubjectItem.subjectId,
          targetClassIds: targetClassIds.length > 0 ? targetClassIds : undefined,
          startDate: pkg.startDate,
          endDate: pkg.endDate,
          status: 'ACTIVE',
          googleSheetUrl: cleanSheet,
          googleFormUrl: cleanForm || undefined,
          scoringConfig: {
            scoringType: 'EQUAL_WEIGHT',
            maxScore: 100,
            correctScore: 1,
            wrongScore: 0,
            unansweredScore: 0,
            allowNegativeMarking: false,
            passingGrade: subj?.passingGrade || 75,
          },
        };
        dbService.saveTryout(newTo);
      }
    }

    onShowToast(
      isSheetChanged
        ? `Link spreadsheet untuk ${editingSubjectItem.subjectName} diperbarui dan data respon lama telah dikosongkan.`
        : `Link spreadsheet untuk ${editingSubjectItem.subjectName} berhasil disimpan.`
    );
    setEditingSubjectItem(null);
    refreshData();
  };

  // Filtered packages
  const filteredPackages = packages.filter(pkg => {
    const matchesSearch =
      pkg.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      pkg.code.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesStatus = statusFilter === 'ALL' || pkg.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  return (
    <div className="space-y-6">
      {/* Top Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 shadow-xs flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="p-2 rounded-xl bg-indigo-100 dark:bg-indigo-950/80 text-indigo-600 dark:text-indigo-400">
              <FolderKanban className="w-5 h-5" />
            </span>
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              Manajemen Paket Ujian (Wadah)
            </h2>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-2xl">
            Kelola wadah ujian (seperti TO Kelas 9, UAS, UTS). Setiap paket mengisolasi kelas target, daftar mata pelajaran, dan link spreadsheet agar data teratur dan akun siswa kelas lain tidak bercampur.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onOpenGFormGuide && (
            <button
              onClick={onOpenGFormGuide}
              className="flex items-center gap-2 px-3.5 py-2.5 bg-teal-50 dark:bg-teal-950/60 hover:bg-teal-100 dark:hover:bg-teal-900/60 text-teal-700 dark:text-teal-300 border border-teal-200 dark:border-teal-800 text-xs font-bold rounded-2xl shadow-2xs transition-all cursor-pointer"
              title="Buka Skrip & Panduan Integrasi Google Form"
            >
              <Sparkles className="w-4 h-4 text-teal-600 dark:text-teal-400" />
              <span>Panduan & Skrip G-Form</span>
            </button>
          )}

          <button
            onClick={handleOpenCreateModal}
            className="flex items-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-2xl shadow-sm transition-all cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Buat Paket Ujian Baru</span>
          </button>
        </div>
      </div>

      {/* Ringkasan Pratinjau Portal Siswa per Jenjang & Detektor Try Out di Luar Wadah */}
      {(() => {
        const allTryouts = dbService.getTryouts() || [];
        const orphanTryouts = allTryouts.filter(t => !dbService.resolvePackageForTryout(t));

        return (
          <div className="space-y-3">
            {availableGrades.length > 0 && (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-4 shadow-xs space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Eye className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                      Pratinjau Wadah yang Tampil di Halaman Siswa per Jenjang
                    </h3>
                  </div>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Atur langsung pada kartu wadah di bawah (Try Out di luar wadah otomatis disembunyikan)
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {availableGrades.map(grade => {
                    const classesInGrade = classes.filter(c => c.gradeLevel === grade);
                    const visiblePkgsForGrade = packages.filter(pkg =>
                      classesInGrade.some(cls => dbService.isExamPackageVisibleToStudent(pkg, cls.id, grade))
                    );

                    return (
                      <div
                        key={grade}
                        className={`p-3 rounded-2xl border text-xs space-y-1.5 ${
                          visiblePkgsForGrade.length === 0
                            ? 'bg-amber-50/70 dark:bg-amber-950/20 border-amber-200 dark:border-amber-800/60'
                            : 'bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-800'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-800 dark:text-slate-200">
                            Siswa Kelas {grade}
                          </span>
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                            visiblePkgsForGrade.length > 0
                              ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                              : 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                          }`}>
                            {visiblePkgsForGrade.length} Wadah Tampil
                          </span>
                        </div>
                        {visiblePkgsForGrade.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {visiblePkgsForGrade.map(vp => (
                              <span
                                key={vp.id}
                                className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 truncate max-w-full"
                              >
                                [{vp.assessmentType === 'TRYOUT' ? 'TO' : vp.assessmentType}] {vp.title}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p className="text-[10px] text-amber-700 dark:text-amber-300 font-medium flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span>Tidak ada wadah yang ditampilkan untuk kelas {grade}</span>
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {orphanTryouts.length > 0 && (
              <div className="bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70 rounded-3xl p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-start sm:items-center gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
                    <div>
                      <p className="text-xs font-bold text-amber-900 dark:text-amber-200">
                        {orphanTryouts.length} Try Out Belum Masuk ke Wadah
                      </p>
                      <p className="text-[11px] text-amber-800/90 dark:text-amber-300/90">
                        Try Out di luar wadah otomatis disembunyikan di halaman siswa. Masukkan ke wadah yang sesuai agar terkontrol dengan rapi.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowOrphanTryoutsPanel(prev => !prev)}
                    className="px-3 py-1.5 bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold rounded-xl transition-colors cursor-pointer shrink-0 self-start sm:self-auto"
                  >
                    {showOrphanTryoutsPanel ? 'Tutup Daftar' : 'Masukkan ke Wadah'}
                  </button>
                </div>

                {showOrphanTryoutsPanel && (
                  <div className="space-y-2 pt-2 border-t border-amber-200/80 dark:border-amber-800/60">
                    {orphanTryouts.map(ot => (
                      <div
                        key={ot.id}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-white dark:bg-slate-900 p-2.5 rounded-2xl border border-amber-200/80 dark:border-slate-800 text-xs"
                      >
                        <div className="min-w-0">
                          <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 mr-2">
                            {ot.code}
                          </span>
                          <span className="font-bold text-slate-800 dark:text-slate-200 truncate">
                            {ot.title}
                          </span>
                        </div>

                        {packages.length > 0 ? (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <select
                              value={assignTargetByTryout[ot.id] || packages[0]?.id || ''}
                              onChange={e =>
                                setAssignTargetByTryout(prev => ({ ...prev, [ot.id]: e.target.value }))
                              }
                              className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-[11px] font-semibold text-slate-800 dark:text-slate-200 max-w-[200px]"
                            >
                              {packages.map(p => (
                                <option key={p.id} value={p.id}>
                                  [{p.assessmentType}] {p.title}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={() => handleAssignOrphanTryout(ot.id)}
                              className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-[11px] font-bold cursor-pointer transition-colors"
                            >
                              Masukkan
                            </button>
                          </div>
                        ) : (
                          <span className="text-[11px] text-amber-700 dark:text-amber-300 italic">
                            Buat wadah baru terlebih dahulu
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* Filter and Search Bar */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 absolute left-3 top-3 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Cari nama atau kode paket ujian..."
            className="w-full pl-9 pr-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-xs text-slate-900 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
          />
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <Filter className="w-4 h-4 text-slate-400" />
          <select
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value as any)}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-700 dark:text-slate-300 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 cursor-pointer"
          >
            <option value="ALL">Semua Status</option>
            <option value="ACTIVE">Aktif (Sedang Berjalan)</option>
            <option value="DRAFT">Draft (Konfigurasi)</option>
            <option value="COMPLETED">Selesai</option>
            <option value="ARCHIVED">Diarsipkan</option>
          </select>
        </div>
      </div>

      {/* Grid of Exam Packages */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filteredPackages.map(pkg => {
          const attachedTryouts = (dbService.getTryouts() || []).filter(t => t.packageId === pkg.id);
          const internalCount = attachedTryouts.filter(t => !t.isExternal).length;
          const externalCount = attachedTryouts.filter(t => t.isExternal).length;
          const externalSubjectIdSet = new Set(
            attachedTryouts.filter(t => t.isExternal).flatMap(t => t.externalSubjectIds || [])
          );

          // Subjek terisi jika ada Google Sheet URL atau tercakup dalam TO Eksternal
          const filledSheetsCount = pkg.subjects.filter(
            s => Boolean(s.googleSheetUrl?.trim()) || externalSubjectIdSet.has(s.subjectId)
          ).length;
          const totalSubjects = pkg.subjects.length;
          const isComplete = totalSubjects > 0 && filledSheetsCount === totalSubjects;
          const targetClassNames = classes
            .filter(c => pkg.targetClassIds?.includes(c.id))
            .map(c => c.name);

          return (
            <div
              key={pkg.id}
              className={`bg-white dark:bg-slate-900 border rounded-3xl p-5 shadow-xs transition-all flex flex-col justify-between ${
                selectedPackage?.id === pkg.id
                  ? 'border-indigo-500 ring-2 ring-indigo-500/20'
                  : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div>
                {/* Header Row */}
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div>
                    <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/80 text-indigo-700 dark:text-indigo-300 border border-indigo-200/50 dark:border-indigo-900/50 mr-2">
                      {pkg.code}
                    </span>
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                      pkg.assessmentType === 'SAS'
                        ? 'bg-emerald-50 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 border border-emerald-200/50 dark:border-emerald-900/50'
                        : pkg.assessmentType === 'SAT'
                        ? 'bg-purple-50 dark:bg-purple-950/80 text-purple-700 dark:text-purple-300 border border-purple-200/50 dark:border-purple-900/50'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                    }`}>
                      {pkg.assessmentType === 'SAS' ? 'SAS (Semester)' : pkg.assessmentType === 'SAT' ? 'SAT (Akhir Tahun)' : 'Try Out'}
                    </span>
                  </div>

                  <button
                    onClick={() => handleTogglePackageStatus(pkg)}
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full cursor-pointer transition-colors ${
                      pkg.status === 'ACTIVE'
                        ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                        : pkg.status === 'COMPLETED'
                        ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                        : 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                    }`}
                    title="Klik untuk mengubah status"
                  >
                    ● {pkg.status}
                  </button>
                </div>

                {/* Title */}
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 mb-1 line-clamp-1">
                  {pkg.title}
                </h3>

                {/* Tryout Composition Badges */}
                <div className="flex flex-wrap items-center gap-1.5 mb-2.5">
                  {(pkg.assessmentType === 'SAS' || pkg.assessmentType === 'SAT') ? (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 border border-emerald-200/60 dark:border-emerald-800/60 flex items-center gap-1">
                      <FileSpreadsheet className="w-3 h-3" />
                      <span>{attachedTryouts.length} Mapel Terjadwal (Google Form)</span>
                    </span>
                  ) : (
                    <>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950/80 text-teal-700 dark:text-teal-300 border border-teal-200/60 dark:border-teal-800/60 flex items-center gap-1">
                        <Layers className="w-3 h-3" />
                        <span>{internalCount} TO Internal</span>
                      </span>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-purple-50 dark:bg-purple-950/80 text-purple-700 dark:text-purple-300 border border-purple-200/60 dark:border-purple-800/60 flex items-center gap-1">
                        <FileSpreadsheet className="w-3 h-3" />
                        <span>{externalCount} TO Eksternal</span>
                      </span>
                    </>
                  )}
                </div>
                {pkg.description && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2 mb-3">
                    {pkg.description}
                  </p>
                )}

                {/* Target Classes Scope */}
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800 space-y-1.5 mb-3">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                    <School className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                    <span>Target Kelas ({targetClassNames.length} Kelas):</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {targetClassNames.length > 0 ? (
                      targetClassNames.map(name => (
                        <span
                          key={name}
                          className="text-[10px] px-1.5 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
                        >
                          {name}
                        </span>
                      ))
                    ) : (
                      <span className="text-[10px] text-slate-400 italic">Belum diatur</span>
                    )}
                  </div>
                </div>

                {/* Kontrol Visibilitas di Portal Siswa */}
                {(() => {
                  const pkgGrades =
                    pkg.targetGrades && pkg.targetGrades.length > 0
                      ? pkg.targetGrades
                      : getGradesForClassIds(pkg.targetClassIds || []);
                  const isPortalOn = pkg.showInStudentPortal !== false && pkg.status !== 'DRAFT';
                  const activeVisibleGrades = !isPortalOn
                    ? []
                    : Array.isArray(pkg.studentVisibleGrades)
                    ? pkg.studentVisibleGrades.filter(g => pkgGrades.includes(g))
                    : pkgGrades;
                  const effectivelyVisible = isPortalOn && activeVisibleGrades.length > 0;

                  return (
                    <div
                      className={`p-2.5 rounded-xl border space-y-2 mb-3 transition-colors ${
                        effectivelyVisible
                          ? 'bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-200/70 dark:border-emerald-800/60'
                          : 'bg-slate-100/80 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[11px] font-bold">
                          {effectivelyVisible ? (
                            <Eye className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          ) : (
                            <EyeOff className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                          )}
                          <span className={effectivelyVisible ? 'text-emerald-800 dark:text-emerald-300' : 'text-slate-600 dark:text-slate-400'}>
                            {pkg.status === 'DRAFT'
                              ? 'Portal Siswa: Nonaktif (Draft)'
                              : effectivelyVisible
                              ? 'Tampil di Portal Siswa'
                              : 'Disembunyikan dari Siswa'}
                          </span>
                        </div>

                        {pkg.status !== 'DRAFT' && (
                          <button
                            type="button"
                            onClick={() => handleToggleStudentPortalVisibility(pkg)}
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-lg border transition-colors cursor-pointer ${
                              effectivelyVisible
                                ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700 hover:bg-emerald-100 dark:hover:bg-emerald-950'
                                : 'bg-indigo-600 text-white border-indigo-600 hover:bg-indigo-500'
                            }`}
                            title={effectivelyVisible ? 'Klik untuk menyembunyikan dari siswa' : 'Klik untuk menampilkan ke siswa'}
                          >
                            {effectivelyVisible ? 'Sembunyikan' : 'Tampilkan'}
                          </button>
                        )}
                      </div>

                      {pkg.status !== 'DRAFT' && pkgGrades.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-[10px] text-slate-500 dark:text-slate-400 mr-0.5">
                            Jenjang tampil:
                          </span>
                          {pkgGrades.map(grade => {
                            const isGradeShown = effectivelyVisible && activeVisibleGrades.includes(grade);
                            return (
                              <button
                                key={grade}
                                type="button"
                                onClick={() => handleTogglePackageVisibleGrade(pkg, grade)}
                                className={`text-[10px] font-bold px-2 py-0.5 rounded-md border transition-colors cursor-pointer flex items-center gap-1 ${
                                  isGradeShown
                                    ? 'bg-emerald-600 text-white border-emerald-600'
                                    : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:border-indigo-400'
                                }`}
                                title={`Klik untuk ${isGradeShown ? 'menyembunyikan' : 'menampilkan'} wadah ini bagi siswa Kelas ${grade}`}
                              >
                                {isGradeShown && <Check className="w-2.5 h-2.5" />}
                                <span>Kls {grade}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Spreadsheet Progress Indicator */}
                <div className="space-y-1.5 mb-4">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-500 flex items-center gap-1">
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-500" />
                      Keterisian Link Spreadsheet:
                    </span>
                    <span className="font-bold text-slate-700 dark:text-slate-300">
                      {filledSheetsCount} / {totalSubjects} Mapel
                    </span>
                  </div>
                  <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-all duration-300 ${
                        isComplete ? 'bg-emerald-500' : 'bg-amber-500'
                      }`}
                      style={{
                        width: `${totalSubjects > 0 ? (filledSheetsCount / totalSubjects) * 100 : 0}%`
                      }}
                    />
                  </div>

                  {/* Ringkasan status mapel yang belum mengisi link */}
                  {(() => {
                    const unfilledSubs = (pkg.subjects || [])
                      .filter(item => !item.googleSheetUrl?.trim())
                      .map(item => subjects.find(s => s.id === item.subjectId)?.name || item.subjectId);

                    if (totalSubjects > 0 && unfilledSubs.length === 0) {
                      return (
                        <div className="mt-2.5 px-2.5 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/60 dark:border-emerald-800/60 flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span>Semua link mapel lengkap ({totalSubjects}/{totalSubjects})</span>
                        </div>
                      );
                    }

                    if (unfilledSubs.length > 0) {
                      return (
                        <div className="mt-2.5 p-2.5 rounded-xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-800/70 text-[11px] text-amber-800 dark:text-amber-300 space-y-1">
                          <div className="flex items-center justify-between font-bold">
                            <span className="flex items-center gap-1">
                              <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                              Belum Ada Link ({unfilledSubs.length} Mapel):
                            </span>
                          </div>
                          <div className="text-[10px] text-amber-700/90 dark:text-amber-400 line-clamp-1 font-medium">
                            {unfilledSubs.slice(0, 3).join(', ')}
                            {unfilledSubs.length > 3 ? ` +${unfilledSubs.length - 3} lainnya` : ''}
                          </div>
                        </div>
                      );
                    }
                    return null;
                  })()}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                <button
                  onClick={() => setSelectedPackage(selectedPackage?.id === pkg.id ? null : pkg)}
                  className="flex items-center gap-1 px-3 py-1.5 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-600 dark:text-indigo-400 text-xs font-semibold rounded-xl transition-colors cursor-pointer"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>{selectedPackage?.id === pkg.id ? 'Tutup Detail' : 'Kelola Mapel & Link'}</span>
                </button>

                <div className="flex items-center gap-1">
                  <button
                    onClick={() => handleOpenEditModal(pkg)}
                    className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                    title="Edit Paket"
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => handleDeletePackage(pkg)}
                    className="p-1.5 text-red-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg transition-colors cursor-pointer"
                    title="Hapus Paket"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}

        {filteredPackages.length === 0 && (
          <div className="col-span-full p-8 text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl">
            <FolderKanban className="w-10 h-10 text-slate-400 mx-auto mb-2 opacity-40" />
            <h4 className="text-sm font-bold text-slate-700 dark:text-slate-300">
              Belum Ada Paket Ujian
            </h4>
            <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
              Silakan klik tombol "Buat Paket Ujian Baru" untuk membuat wadah pertama Anda.
            </p>
          </div>
        )}
      </div>

      {/* Drawer Detail: Mapel & Link Spreadsheet di Dalam Paket yang Dipilih */}
      {selectedPackage && (() => {
        const pkgTryouts = (dbService.getTryouts() || []).filter(t => t.packageId === selectedPackage.id);
        const internalTos = pkgTryouts.filter(t => !t.isExternal);
        const externalTos = pkgTryouts.filter(t => t.isExternal);
        const isSelectedSatSas = selectedPackage.assessmentType === 'SAS' || selectedPackage.assessmentType === 'SAT';

        return (
        <div className="bg-white dark:bg-slate-900 border-2 border-indigo-500/40 rounded-3xl p-6 shadow-lg space-y-6 animate-in fade-in duration-200">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold px-2 py-0.5 rounded-md bg-indigo-600 text-white font-mono">
                  {selectedPackage.code}
                </span>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Kelola Wadah: {selectedPackage.title}
                </h3>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {isSelectedSatSas
                  ? `Rekapitulasi jadwal asesmen ${selectedPackage.assessmentType} (Google Form) dan status link spreadsheet tiap mata pelajaran.`
                  : 'Rekapitulasi seluruh Try Out (Internal & Eksternal) dan status link spreadsheet tiap mata pelajaran.'}
              </p>
            </div>

            <button
              onClick={() => setSelectedPackage(null)}
              className="px-3 py-1.5 text-xs text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 border border-slate-200 dark:border-slate-800 rounded-xl cursor-pointer self-start sm:self-auto"
            >
              Tutup Panel
            </button>
          </div>

          {/* ── SECTION A: DAFTAR TRY OUT / ASESMEN TERDAFTAR DI WADAH INI ── */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                  {isSelectedSatSas
                    ? `Jadwal Ujian Terdaftar di Wadah Ini (${pkgTryouts.length} Mapel)`
                    : `Try Out Terdaftar di Wadah Ini (${pkgTryouts.length} Paket TO)`}
                </h4>
              </div>
              <div className="flex items-center gap-2">
                {isSelectedSatSas ? (
                  <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950 px-2.5 py-0.5 rounded-lg border border-emerald-200/60 dark:border-emerald-800/60">
                    {pkgTryouts.length} Google Form
                  </span>
                ) : (
                  <>
                    <span className="text-[11px] font-bold text-teal-700 dark:text-teal-300 bg-teal-50 dark:bg-teal-950 px-2.5 py-0.5 rounded-lg border border-teal-200/60 dark:border-teal-800/60">
                      {internalTos.length} Internal
                    </span>
                    <span className="text-[11px] font-bold text-purple-700 dark:text-purple-300 bg-purple-50 dark:bg-purple-950 px-2.5 py-0.5 rounded-lg border border-purple-200/60 dark:border-purple-800/60">
                      {externalTos.length} Eksternal
                    </span>
                  </>
                )}
              </div>
            </div>

            {pkgTryouts.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {pkgTryouts.map(toItem => {
                  const toScores = dbService.getScoresByTryout(toItem.id);
                  const isExt = Boolean(toItem.isExternal || toItem.source === 'EXTERNAL');

                  return (
                    <div
                      key={toItem.id}
                      className="p-3.5 rounded-2xl border bg-slate-50/80 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 space-y-2 flex flex-col justify-between"
                    >
                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200">
                            {toItem.code}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                isSelectedSatSas
                                  ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                                  : isExt
                                  ? 'bg-purple-100 dark:bg-purple-950 text-purple-700 dark:text-purple-300 border-purple-300 dark:border-purple-800'
                                  : 'bg-teal-100 dark:bg-teal-950 text-teal-700 dark:text-teal-300 border-teal-300 dark:border-teal-800'
                              }`}
                            >
                              {isSelectedSatSas ? 'Google Form' : isExt ? 'TO Eksternal' : 'TO Internal'}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                if (window.confirm(`Hapus jadwal ${isSelectedSatSas ? 'Ujian' : 'Try Out'} '${toItem.title}' (${toItem.code}) beserta seluruh nilainya dari sistem?`)) {
                                  dbService.deleteTryout(toItem.id, currentUser);
                                  onShowToast(`Jadwal '${toItem.title}' (${toItem.code}) berhasil dihapus dari semua perangkat.`);
                                  refreshData();
                                }
                              }}
                              className="p-1 text-red-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg transition-colors cursor-pointer"
                              title={`Hapus ${toItem.code}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="text-xs font-bold text-slate-900 dark:text-slate-100 line-clamp-1">
                          {toItem.title}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 flex items-center justify-between">
                          <span>Status: <strong className="uppercase">{toItem.status}</strong></span>
                          <span className="font-semibold text-indigo-600 dark:text-indigo-400">{toScores.length} Siswa Dinilai</span>
                        </div>
                      </div>

                      {isExt && !isSelectedSatSas && toItem.externalSubjects && toItem.externalSubjects.length > 0 && (
                        <div className="pt-2 border-t border-slate-200/60 dark:border-slate-800 text-[10px] text-slate-500">
                          <span className="font-medium text-slate-600 dark:text-slate-400">Mapel: </span>
                          <span className="line-clamp-1">{toItem.externalSubjects.join(', ')}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="p-4 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-xs text-slate-500">
                {isSelectedSatSas
                  ? `Belum ada jadwal asesmen ${selectedPackage.assessmentType} yang dimasukkan ke wadah ini. Guru dapat menghubungkan Google Form ke wadah ini pada menu Asesmen Sumatif.`
                  : 'Belum ada Try Out yang dimasukkan ke wadah ini. Guru dapat memilih wadah ini saat membuat TO Internal maupun TO Eksternal.'}
              </div>
            )}
          </div>

          {/* ── SECTION B: DAFTAR MAPEL & STATUS INTEGRASI ── */}
          {(() => {
            const unfilledList = selectedPackage.subjects.filter(item => !item.googleSheetUrl?.trim());
            const filledList = selectedPackage.subjects.filter(item => Boolean(item.googleSheetUrl?.trim()));

            const handleCopyWaReminder = () => {
              const missingNames = unfilledList.map(item => subjects.find(s => s.id === item.subjectId)?.name || item.subjectId);
              if (missingNames.length === 0) {
                onShowToast('Seluruh mata pelajaran sudah memiliki tautan spreadsheet.');
                return;
              }

              const text = `🔔 *Pengingat Asesmen ${selectedPackage.assessmentType} - ${selectedPackage.title}*\n\n` +
                `Kepada Bapak/Ibu Guru pengampu mata pelajaran berikut, dimohon untuk segera menginputkan tautan Google Form dan Spreadsheet respons ke sistem:\n\n` +
                missingNames.map((s, idx) => `${idx + 1}. ${s}`).join('\n') +
                `\n\nTerima kasih atas kerja samanya. 🙏`;

              navigator.clipboard.writeText(text);
              onShowToast(`Pesan pengingat untuk ${missingNames.length} mapel berhasil disalin ke clipboard!`);
            };

            const displayedSubjects = selectedPackage.subjects.filter(item => {
              const hasSheet = Boolean(item.googleSheetUrl?.trim());
              if (adminSubFilter === 'FILLED') return hasSheet;
              if (adminSubFilter === 'UNFILLED') return !hasSheet;
              return true;
            });

            return (
              <div className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-800">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-2">
                    <BookOpen className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    <span>Status Mata Pelajaran &amp; Sumber Nilai ({selectedPackage.subjects.length} Mapel)</span>
                  </h4>

                  <div className="flex items-center gap-2 flex-wrap">
                    {/* Filter Tabs: Semua / Lengkap / Belum */}
                    <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-0.5 text-xs font-semibold">
                      <button
                        type="button"
                        onClick={() => setAdminSubFilter('ALL')}
                        className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                          adminSubFilter === 'ALL'
                            ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs font-bold'
                            : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                        }`}
                      >
                        Semua ({selectedPackage.subjects.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setAdminSubFilter('FILLED')}
                        className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                          adminSubFilter === 'FILLED'
                            ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-2xs font-bold'
                            : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                        }`}
                      >
                        Sudah Lengkap ({filledList.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setAdminSubFilter('UNFILLED')}
                        className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                          adminSubFilter === 'UNFILLED'
                            ? 'bg-white dark:bg-slate-900 text-amber-600 dark:text-amber-400 shadow-2xs font-bold'
                            : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                        }`}
                      >
                        Belum Isi ({unfilledList.length})
                      </button>
                    </div>

                    {/* Tombol Salin Pengingat WA */}
                    {unfilledList.length > 0 && (
                      <button
                        type="button"
                        onClick={handleCopyWaReminder}
                        className="px-3 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-2xs transition-colors"
                        title="Salin pesan pengingat ke clipboard untuk dibagikan ke WhatsApp"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>Salin Pengingat WA ({unfilledList.length})</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-400 uppercase text-[10px]">
                        <th className="py-2.5 px-3">Mata Pelajaran</th>
                        <th className="py-2.5 px-3">Peserta Ujian</th>
                        <th className="py-2.5 px-3">Status Link</th>
                        <th className="py-2.5 px-3">Terakhir Diperbarui</th>
                        <th className="py-2.5 px-3">Google Spreadsheet</th>
                        <th className="py-2.5 px-3 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {displayedSubjects.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-xs text-slate-400 italic">
                            Tidak ada mata pelajaran dengan filter ini.
                          </td>
                        </tr>
                      ) : (
                        displayedSubjects.map(item => {
                          const subj = subjects.find(s => s.id === item.subjectId);
                          const hasSheet = Boolean(item.googleSheetUrl?.trim());
                          const isCustomEnrolled = Boolean(item.enrolledStudentIds && item.enrolledStudentIds.length > 0);
                          const enrolledCount = isCustomEnrolled ? item.enrolledStudentIds!.length : 0;
                          const allTeachers = dbService.getTeachers() || [];
                          const teacherForSubj = allTeachers.find(t => (t.subjectPermissions || []).includes(item.subjectId));
                          const extToForSubj = pkgTryouts.find(t =>
                            t.isExternal && (
                              (t.externalSubjectIds && t.externalSubjectIds.includes(item.subjectId)) ||
                              (t.externalSubjects && subj && t.externalSubjects.includes(subj.name))
                            )
                          );
                          const isSyncedViaExternal = Boolean(!hasSheet && extToForSubj && !isSelectedSatSas);

                          return (
                            <tr key={item.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                              <td className="py-3 px-3">
                                <div className="font-bold text-slate-900 dark:text-slate-100">
                                  {subj?.name || item.subjectId}
                                </div>
                                <span className="text-[10px] text-slate-400 font-mono">
                                  {subj?.code || 'MAPEL'} • {subj?.category || 'WAJIB'}
                                </span>
                              </td>

                              <td className="py-3 px-3">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEnrollmentTargetSubj({
                                      package: selectedPackage,
                                      subjectItem: item,
                                      subjectName: subj?.name || item.subjectId,
                                      subjectCode: subj?.code || 'MAPEL',
                                    })
                                  }
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-semibold cursor-pointer border transition-all ${
                                    isCustomEnrolled
                                      ? 'bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800 hover:bg-purple-100 shadow-2xs'
                                      : 'bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-200/70'
                                  }`}
                                  title="Klik untuk mengatur siswa peserta mapel ini (misal: Agama / Peminatan)"
                                >
                                  <Users className={`w-3.5 h-3.5 ${isCustomEnrolled ? 'text-purple-600 dark:text-purple-400' : 'text-slate-500'}`} />
                                  <span>
                                    {isCustomEnrolled ? `${enrolledCount} Siswa Khusus` : 'Semua Siswa'}
                                  </span>
                                  <Edit2 className="w-2.5 h-2.5 opacity-60 ml-0.5" />
                                </button>
                              </td>

                              <td className="py-3 px-3">
                                {hasSheet ? (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                                    <CheckCircle2 className="w-3 h-3" />
                                    <span>Terhubung (GSheet)</span>
                                  </span>
                                ) : isSyncedViaExternal ? (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-purple-100 dark:bg-purple-950 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800">
                                    <CheckCircle2 className="w-3 h-3" />
                                    <span>TO Eksternal ({extToForSubj?.code})</span>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300">
                                    <AlertCircle className="w-3 h-3" />
                                    <span>Belum Ada Link</span>
                                  </span>
                                )}
                              </td>

                              <td className="py-3 px-3 text-slate-500">
                                {item.lastUpdatedBy ? (
                                  <div>
                                    <span className="font-medium text-slate-700 dark:text-slate-300 block">
                                      {item.lastUpdatedBy}
                                    </span>
                                    <span className="text-[10px] text-slate-400">
                                      {item.updatedAt ? new Date(item.updatedAt).toLocaleDateString('id-ID') : '-'}
                                    </span>
                                  </div>
                                ) : (
                                  <span className="text-slate-400 italic">Belum diinput</span>
                                )}
                              </td>

                              <td className="py-3 px-3 max-w-xs truncate text-slate-600 dark:text-slate-400">
                                {hasSheet ? (
                                  <a
                                    href={item.googleSheetUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline"
                                  >
                                    <ExternalLink className="w-3 h-3 shrink-0" />
                                    <span className="truncate">{item.googleSheetUrl}</span>
                                  </a>
                                ) : isSyncedViaExternal ? (
                                  <span className="text-purple-700 dark:text-purple-300 text-[11px] font-medium flex items-center gap-1">
                                    <FileSpreadsheet className="w-3.5 h-3.5" />
                                    <span>Rekap Nilai Eksternal ({extToForSubj?.title || extToForSubj?.code})</span>
                                  </span>
                                ) : (
                                  <span className="text-slate-400 text-[11px] italic">
                                    Belum ada link spreadsheet
                                  </span>
                                )}
                              </td>

                              <td className="py-3 px-3 text-right">
                                <div className="flex items-center justify-end gap-1.5 flex-wrap">
                                  {teacherForSubj && (
                                    <button
                                      type="button"
                                      onClick={() => handleImpersonateTeacherForSubj(teacherForSubj)}
                                      className="px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 rounded-xl text-xs font-semibold cursor-pointer transition-colors flex items-center gap-1"
                                      title={`Masuk ke akun ${teacherForSubj.name} untuk membantu input link`}
                                    >
                                      <LogIn className="w-3 h-3" />
                                      <span>Akun Guru</span>
                                    </button>
                                  )}
                                  <button
                                    onClick={() =>
                                      setEditingSubjectItem({
                                        pkgId: selectedPackage.id,
                                        subjectId: item.subjectId,
                                        subjectName: subj?.name || item.subjectId,
                                        sheetUrl: item.googleSheetUrl || '',
                                        formUrl: item.googleFormUrl || ''
                                      })
                                    }
                                    className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-semibold cursor-pointer shadow-2xs transition-colors"
                                  >
                                    {hasSheet ? 'Ganti Link' : 'Input Link (Bantu Guru)'}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </div>
        );
      })()}

      {/* MODAL 1: BUAT / EDIT PAKET UJIAN */}
      {showPackageModal && (
        <div className="fixed inset-0 bg-slate-900/80 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <FolderKanban className="w-5 h-5 text-indigo-600" />
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {editingPackageId ? 'Edit Paket Ujian (Wadah)' : 'Buat Paket Ujian Baru'}
                </h3>
              </div>
              <button
                onClick={() => setShowPackageModal(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSavePackage} className="space-y-4 text-xs">
              {/* Row 1: Judul & Kode */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2 space-y-1">
                  <label className="font-semibold text-slate-700 dark:text-slate-300">
                    Nama Paket Ujian *
                  </label>
                  <input
                    type="text"
                    required
                    value={formTitle}
                    onChange={e => setFormTitle(e.target.value)}
                    placeholder="Contoh: Try Out 1 Kelas 9 2024/2025"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label className="font-semibold text-slate-700 dark:text-slate-300">
                      Kode Paket *
                    </label>
                    <button
                      type="button"
                      onClick={() => setFormCode(generateSmartCode(formType, formTargetClassIds))}
                      className="text-[11px] text-indigo-600 dark:text-indigo-400 font-bold hover:underline flex items-center gap-1 cursor-pointer"
                      title="Generate kode unik otomatis sesuai tipe asesmen dan jenjang kelas"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>Buat Kode Cerdas</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    required
                    value={formCode}
                    onChange={e => setFormCode(e.target.value.toUpperCase())}
                    placeholder="Contoh: SAT-KLS9 atau TO-KLS8"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl uppercase font-mono"
                  />
                </div>
              </div>

              {/* Row 2: Tipe & Tahun Ajaran */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-semibold text-slate-700 dark:text-slate-300">
                    Tipe Asesmen
                  </label>
                  <select
                    value={formType}
                    onChange={e => {
                      const nextType = e.target.value as AssessmentType;
                      setFormType(nextType);
                      if (
                        !formCode ||
                        formCode.startsWith('TO-') ||
                        formCode.startsWith('SAS-') ||
                        formCode.startsWith('SAT-') ||
                        formCode.startsWith('PKT-')
                      ) {
                        setFormCode(generateSmartCode(nextType, formTargetClassIds));
                      }
                    }}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl"
                  >
                    <option value="TRYOUT">Try Out (TO)</option>
                    <option value="SAS">Sumatif Akhir Semester (SAS)</option>
                    <option value="SAT">Sumatif Akhir Tahun (SAT)</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="font-semibold text-slate-700 dark:text-slate-300">
                    Tahun Ajaran
                  </label>
                  <select
                    value={formAcademicYearId}
                    onChange={e => setFormAcademicYearId(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl"
                  >
                    {academicYears.map(ay => (
                      <option key={ay.id} value={ay.id}>
                        {ay.yearLabel} ({ay.semester === 'ODD' ? 'Ganjil' : 'Genap'})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Row 3: Target Kelas (Sesuai kesepakatan: Tombol Cepat Tingkat + Checkbox Ruang Kelas) */}
              <div className="space-y-2 p-3 bg-indigo-50/50 dark:bg-indigo-950/20 border border-indigo-100 dark:border-indigo-900/60 rounded-2xl">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-slate-900 dark:text-slate-100 block">
                      Target Kelas (Wadah ini berlaku untuk siapa?) *
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Siswa di luar kelas ini tidak akan melihat paket ini di akunnya.
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={handleSelectAllClasses}
                    className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer self-start sm:self-auto"
                  >
                    {formTargetClassIds.length === classes.length ? 'Batal Pilih Semua' : 'Pilih Semua Kelas'}
                  </button>
                </div>

                {/* Tombol Pintas per Tingkat */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[10px] text-slate-500 font-semibold mr-1">
                    Pilih Cepat Tingkat:
                  </span>
                  {availableGrades.map(grade => {
                    const classIdsInGrade = classes.filter(c => c.gradeLevel === grade).map(c => c.id);
                    const isAllInGradeSelected = classIdsInGrade.every(id =>
                      formTargetClassIds.includes(id)
                    );

                    return (
                      <button
                        key={grade}
                        type="button"
                        onClick={() => handleToggleGradeClasses(grade)}
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors cursor-pointer ${
                          isAllInGradeSelected
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {isAllInGradeSelected ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                        <span>Semua Kelas {grade}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Checkbox per Ruang Kelas */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2">
                  {classes.map(c => {
                    const isSelected = formTargetClassIds.includes(c.id);
                    return (
                      <label
                        key={c.id}
                        onClick={() => handleToggleSingleClass(c.id)}
                        className={`flex items-center gap-2 p-2 rounded-xl border cursor-pointer select-none transition-colors ${
                          isSelected
                            ? 'bg-indigo-100 dark:bg-indigo-950/80 border-indigo-300 dark:border-indigo-700 text-indigo-900 dark:text-indigo-200 font-bold'
                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-400'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          readOnly
                          className="rounded-sm text-indigo-600 focus:ring-0"
                        />
                        <span>{c.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Row 3.5: Visibilitas Portal Siswa (Pilih Jenjang yang Boleh Melihat Wadah Ini) */}
              {(() => {
                const selectedGrades = getGradesForClassIds(formTargetClassIds);
                return (
                  <div className="space-y-2.5 p-3 bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-900/60 rounded-2xl">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                          {formShowInStudentPortal ? (
                            <Eye className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <EyeOff className="w-4 h-4 text-slate-500" />
                          )}
                          <span>Tampilan di Halaman Siswa (Portal Siswa)</span>
                        </span>
                        <span className="text-[11px] text-slate-500 block mt-0.5">
                          Atur apakah wadah ini tampil ke siswa dan jenjang mana saja yang diizinkan melihatnya. Guru &amp; Admin tetap bisa mengakses penuh.
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setFormShowInStudentPortal(prev => {
                            const next = !prev;
                            if (next && formStudentVisibleGrades.length === 0 && selectedGrades.length > 0) {
                              setFormStudentVisibleGrades(selectedGrades);
                            }
                            return next;
                          });
                        }}
                        className={`px-3 py-1.5 rounded-xl text-[11px] font-bold border transition-colors cursor-pointer shrink-0 self-start sm:self-auto ${
                          formShowInStudentPortal
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                        }`}
                      >
                        {formShowInStudentPortal ? 'Tampil di Siswa: AKTIF' : 'Disembunyikan dari Siswa'}
                      </button>
                    </div>

                    {formShowInStudentPortal && (
                      <div className="pt-1 space-y-1.5">
                        <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 block">
                          Pilih Jenjang yang Boleh Melihat Wadah Ini di Portal Siswa:
                        </span>
                        {selectedGrades.length > 0 ? (
                          <div className="flex flex-wrap gap-2">
                            {selectedGrades.map(grade => {
                              const isShown = formStudentVisibleGrades.includes(grade);
                              return (
                                <button
                                  key={grade}
                                  type="button"
                                  onClick={() => handleToggleFormVisibleGrade(grade)}
                                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                                    isShown
                                      ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs'
                                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:border-emerald-400'
                                  }`}
                                >
                                  {isShown ? <Check className="w-3.5 h-3.5" /> : <X className="w-3.5 h-3.5 opacity-50" />}
                                  <span>Kelas {grade}</span>
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <p className="text-[11px] text-slate-400 italic">
                            Pilih minimal 1 kelas target di atas untuk mengatur jenjang yang tampil di Portal Siswa.
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Row 4: Pilihan Mata Pelajaran */}
              <div className="space-y-2 p-3 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-2xl">
                <div className="flex items-center justify-between">
                  <div>
                    <span className="font-bold text-slate-900 dark:text-slate-100 block">
                      Mata Pelajaran yang Dimasukkan ke Wadah *
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Pilih mapel apa saja yang diujikan dalam paket ini.
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={handleSelectAllSubjects}
                    className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                  >
                    {formSubjectIds.length === subjects.length ? 'Batal Pilih Semua' : 'Pilih Semua Mapel'}
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                  {subjects.map(s => {
                    const isSelected = formSubjectIds.includes(s.id);
                    return (
                      <label
                        key={s.id}
                        onClick={() => handleToggleSubject(s.id)}
                        className={`flex items-center gap-2 p-2 rounded-xl border cursor-pointer select-none transition-colors ${
                          isSelected
                            ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-200 font-bold'
                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-400'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          readOnly
                          className="rounded-sm text-emerald-600 focus:ring-0"
                        />
                        <span className="truncate">{s.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Buttons */}
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowPackageModal(false)}
                  className="px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl font-semibold cursor-pointer text-slate-600 dark:text-slate-300"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl font-bold cursor-pointer shadow-sm"
                >
                  {editingPackageId ? 'Simpan Perubahan' : 'Buat Paket Ujian'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: INPUT / GANTI LINK SPREADSHEET (BANTU GURU SENIOR) */}
      {editingSubjectItem && (
        <div className="fixed inset-0 bg-slate-900/80 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Input Link Spreadsheet
                  </h3>
                  <span className="text-[11px] text-slate-500">
                    Mapel: <strong>{editingSubjectItem.subjectName}</strong>
                  </span>
                </div>
              </div>
              <button
                onClick={() => setEditingSubjectItem(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveSpreadsheetLink} className="space-y-3 text-xs">
              <div className="space-y-1">
                <label className="font-semibold text-slate-700 dark:text-slate-300">
                  Tautan Google Spreadsheet Hasil Respon Siswa *
                </label>
                <input
                  type="url"
                  required
                  value={editingSubjectItem.sheetUrl}
                  onChange={e =>
                    setEditingSubjectItem({ ...editingSubjectItem, sheetUrl: e.target.value })
                  }
                  placeholder="https://docs.google.com/spreadsheets/d/..."
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl"
                />
                <span className="text-[10px] text-slate-400 block">
                  Pastikan spreadsheet diatur agar dapat diakses (minimal 'Anyone with the link can view').
                </span>
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-slate-700 dark:text-slate-300">
                  Tautan Google Form Soal (Opsional)
                </label>
                <input
                  type="url"
                  value={editingSubjectItem.formUrl}
                  onChange={e =>
                    setEditingSubjectItem({ ...editingSubjectItem, formUrl: e.target.value })
                  }
                  placeholder="https://forms.google.com/..."
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl"
                />
              </div>

              <div className="p-3 bg-teal-50 dark:bg-teal-950/30 rounded-xl border border-teal-200 dark:border-teal-900 text-[11px] text-teal-800 dark:text-teal-300 flex items-center justify-between">
                <div>
                  <strong>Skrip Google Form Otomatis:</strong>
                  <p className="text-[10px] text-teal-700 dark:text-teal-400 mt-0.5">Mendukung soal acak, pilihan A-E, PGK, dan kunci jawaban presisi.</p>
                </div>
                {onOpenGFormGuide && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingSubjectItem(null);
                      onOpenGFormGuide();
                    }}
                    className="px-2.5 py-1 bg-teal-600 hover:bg-teal-500 text-white rounded-lg text-[10px] font-bold shrink-0 ml-2 shadow-2xs cursor-pointer"
                  >
                    Buka Skrip
                  </button>
                )}
              </div>

              <div className="p-3 bg-emerald-50 dark:bg-emerald-950/30 rounded-xl border border-emerald-200 dark:border-emerald-900 text-[11px] text-emerald-800 dark:text-emerald-300">
                <strong>Fitur Bantuan:</strong> Link ini akan tersimpan dengan catatan telah diinput oleh <strong>{currentUser?.name || 'Admin'}</strong>, sehingga guru yang bersangkutan tidak perlu menginputnya lagi.
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingSubjectItem(null)}
                  className="px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl font-semibold cursor-pointer text-slate-600 dark:text-slate-300"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-bold cursor-pointer shadow-sm"
                >
                  Simpan Link
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: PENGATURAN PESERTA MAPEL (SELEKTIF / KHUSUS) */}
      {enrollmentTargetSubj && (
        <SubjectEnrollmentModal
          isOpen={Boolean(enrollmentTargetSubj)}
          onClose={() => setEnrollmentTargetSubj(null)}
          packageName={enrollmentTargetSubj.package.title}
          subjectName={enrollmentTargetSubj.subjectName}
          subjectCode={enrollmentTargetSubj.subjectCode}
          targetClasses={classes.filter(c => enrollmentTargetSubj.package.targetClassIds?.includes(c.id))}
          allStudents={dbService.getStudents() || []}
          initialEnrolledStudentIds={enrollmentTargetSubj.subjectItem.enrolledStudentIds}
          onSave={enrolledIds => {
            dbService.updateExamPackageSubject(
              enrollmentTargetSubj.package.id,
              enrollmentTargetSubj.subjectItem.subjectId,
              { enrolledStudentIds: enrolledIds },
              currentUser
            );
            onShowToast(`Pengaturan peserta mapel '${enrollmentTargetSubj.subjectName}' berhasil disimpan.`);
            refreshData();
          }}
        />
      )}
    </div>
  );
};
