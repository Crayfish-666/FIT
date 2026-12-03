/**
 * FIT 刷题软件核心逻辑（Vue 3 · Apple Liquid Glass V1.2.0）
 * - 120Hz 3-Slot GPU Follow-Finger Pager
 * - Per-Section × Mode Persistent Checkpoints
 * - Reverse-Engineered Knowledge Points & Cloze Memorization
 * - Custom Liquid Glass Mistake Filter Sheet
 */

const STORAGE_KEY = "fit_quiz_clean_v2";
const RING_CIRCUMFERENCE = 2 * Math.PI * 41; // ~257.61
const { createApp } = Vue;

const app = createApp({
  data() {
    return {
      bank: window.QUESTION_BANK || { title: "信息技术基础", chapters: [] },
      knowledgeBank: window.KNOWLEDGE_BANK || { version: 1, sections: [] },
      allQuestions: [],
      questionMap: {},
      currentTab: "home", // home | knowledge | mistakes | search | stats | quiz
      previousTab: "home",
      activeModule: "base", // base | ext
      activeChapters: ["ch1"],
      displayHz: 0,
      lastBackPressAt: 0,

      // 自动跳题视觉状态
      autoNextPendingId: null,

      // 持久化数据
      records: {},
      mistakes: [],
      favorites: [],
      masteredKnowledge: [],
      sectionCheckpoints: {},
      lastSession: null,
      settings: {
        darkMode: false,
        autoNextOnCorrect: false,
        autoNextDelay: 320, // 200 | 320 | 600
        autoRemoveMistake: false
      },

      // 考点学习状态
      knowledge: {
        sectionId: "all",
        studyMode: "read", // read | cloze
        onlyUnmastered: false,
        revealedTokens: {}
      },

      // 错题本三级筛选 + 自定义半屏选择器
      mistakeFilter: {
        chapterId: "all",
        sectionId: "all",
        type: "all"
      },
      mistakePicker: {
        open: false,
        field: "chapter", // chapter | section | type
        onlyWithMistakes: true
      },

      // 搜题与收藏
      search: {
        keyword: "",
        scope: "all" // all | fav
      },

      // 小节练习模式面板
      sectionSheet: {
        open: false,
        chapter: null,
        section: null,
        launchMode: "practice", // practice | memorize
        restartFresh: false
      },

      // 练习会话状态
      quiz: {
        title: "",
        mode: "practice", // practice | memorize
        checkpointKey: null,
        queue: [],
        currentIndex: 0,
        tempMultiSelected: [],
        tempBlankText: "",
        sessionResults: {},
        showSheet: false
      },

      // 辅助浮层状态
      toastMessage: "",
      toastTimer: null,
      lightboxSrc: "",
      confirmModal: {
        open: false,
        title: "",
        message: "",
        onConfirm: null
      },
      backupModal: {
        open: false,
        mode: "export", // export | import
        text: ""
      }
    };
  },

  computed: {
    navTitle() {
      const titles = {
        home: "题库",
        knowledge: "考点速记",
        mistakes: "错题本",
        search: "检索与收藏",
        stats: "数据与设置"
      };
      return titles[this.currentTab] || "题库";
    },

    stats() {
      const totalCount = this.allQuestions.length;
      const answeredIds = Object.keys(this.records).filter((id) => !!this.questionMap[id]);
      const answeredCount = answeredIds.length;
      const correctCount = answeredIds.filter((id) => this.records[id] && this.records[id].isCorrect).length;
      const accuracy = answeredCount > 0 ? Math.round((correctCount / answeredCount) * 100) : 0;
      const progressPercent = totalCount > 0 ? Math.round((answeredCount / totalCount) * 100) : 0;
      return { totalCount, answeredCount, correctCount, accuracy, progressPercent };
    },

    progressRingDashOffset() {
      const pct = this.stats.progressPercent;
      return (RING_CIRCUMFERENCE * (1 - pct / 100)).toFixed(2);
    },

    filteredChapters() {
      const chapters = this.bank.chapters || [];
      return chapters
        .map((ch, idx) => ({ ch, globalIdx: idx }))
        .filter(({ ch }) => {
          const isExt = !!(ch.module && ch.module.indexOf("扩展") !== -1);
          return this.activeModule === "ext" ? isExt : !isExt;
        });
    },

    quickStartTarget() {
      for (const ch of this.bank.chapters || []) {
        for (const sec of ch.sections || []) {
          if (sec.questions && sec.questions.length > 0) {
            return { chapter: ch, section: sec };
          }
        }
      }
      return null;
    },

    // ---- 考点计算属性 ----
    knowledgeSections() {
      return (this.knowledgeBank && this.knowledgeBank.sections) || [];
    },

    allKnowledgeCards() {
      const list = [];
      this.knowledgeSections.forEach((sec) => {
        (sec.cards || []).forEach((card) => {
          const validIds = (card.questionIds || []).filter((id) => !!this.questionMap[id]);
          list.push({
            ...card,
            chapterId: sec.chapterId,
            chapterNumber: sec.chapterNumber,
            chapterTitle: sec.chapterTitle,
            sectionId: sec.sectionId,
            sectionNumber: sec.sectionNumber,
            sectionTitle: sec.sectionTitle,
            validQuestionIds: validIds,
            validQuestionCount: validIds.length
          });
        });
      });
      return list;
    },

    knowledgeStats() {
      const total = this.allKnowledgeCards.length;
      const mastered = this.allKnowledgeCards.filter((c) => this.masteredKnowledge.includes(c.id)).length;
      const remaining = Math.max(0, total - mastered);
      const percent = total > 0 ? Math.round((mastered / total) * 100) : 0;
      return { total, mastered, remaining, percent };
    },

    filteredKnowledgeCards() {
      return this.allKnowledgeCards.filter((card) => {
        if (this.knowledge.sectionId !== "all" && card.sectionId !== this.knowledge.sectionId) {
          return false;
        }
        if (this.knowledge.onlyUnmastered && this.masteredKnowledge.includes(card.id)) {
          return false;
        }
        return true;
      });
    },

    areAllVisibleClozeRevealed() {
      const cards = this.filteredKnowledgeCards;
      if (cards.length === 0) return false;
      let totalKeys = 0;
      for (const card of cards) {
        const keys = this.getCardTokenKeys(card);
        totalKeys += keys.length;
        for (const k of keys) {
          if (!this.knowledge.revealedTokens[k]) return false;
        }
      }
      return totalKeys > 0;
    },

    // ---- 刷题 3-Slot Pager ----
    currentQuestion() {
      return this.quiz.queue[this.quiz.currentIndex] || null;
    },

    pagerSlots() {
      const idx = this.quiz.currentIndex;
      const q = this.quiz.queue || [];
      return [
        { slotKey: "prev", q: idx > 0 ? q[idx - 1] : null, idx: idx - 1 },
        { slotKey: "curr", q: q[idx] || null, idx: idx },
        { slotKey: "next", q: idx < q.length - 1 ? q[idx + 1] : null, idx: idx + 1 }
      ];
    },

    currentSessionResult() {
      if (!this.currentQuestion) return null;
      return this.quiz.sessionResults[this.currentQuestion.id] || null;
    },

    isQuestionRevealed() {
      return this.isQuestionRevealedFor(this.currentQuestion);
    },

    quizProgressPercent() {
      if (!this.quiz.queue.length) return 0;
      return Math.round(((this.quiz.currentIndex + 1) / this.quiz.queue.length) * 100);
    },

    multiSubmitBtnText() {
      const selected = this.quiz.tempMultiSelected;
      if (!selected || selected.length === 0) {
        return "确认提交";
      }
      return "确认提交 (" + selected.join("") + ")";
    },

    // ---- 小节弹窗断点检测 ----
    hasAnyCheckpointForSheet() {
      const sec = this.sectionSheet.section;
      if (!sec) return false;
      const mode = this.sectionSheet.launchMode || "practice";
      const types = ["all", "unanswered", "random", "mistakes", "single", "multiple", "judge", "blank"];
      return types.some((ft) => !!this.getSectionCheckpoint(sec.id, ft, mode));
    },

    // ---- 错题本筛选 & 自定义选择器 ----
    mistakeObjects() {
      return this.mistakes.map((id) => this.questionMap[id]).filter(Boolean);
    },

    hasActiveMistakeFilter() {
      return (
        this.mistakeFilter.chapterId !== "all" ||
        this.mistakeFilter.sectionId !== "all" ||
        this.mistakeFilter.type !== "all"
      );
    },

    activeChapterFilterLabel() {
      if (this.mistakeFilter.chapterId === "all") return "全部章节";
      const ch = (this.bank.chapters || []).find((c) => c.id === this.mistakeFilter.chapterId);
      return ch ? ch.number : "全部章节";
    },

    activeSectionFilterLabel() {
      if (this.mistakeFilter.sectionId === "all") return "全部小节";
      for (const ch of this.bank.chapters || []) {
        const sec = (ch.sections || []).find((s) => s.id === this.mistakeFilter.sectionId);
        if (sec) {
          return sec.number === "整章" ? ch.number + "整章" : sec.number;
        }
      }
      return "全部小节";
    },

    activeTypeFilterLabel() {
      const map = {
        all: "全部题型",
        single: "单选题",
        multiple: "多选题",
        judge: "判断题",
        blank: "填空题"
      };
      return map[this.mistakeFilter.type] || "全部题型";
    },

    mistakePickerTitle() {
      if (this.mistakePicker.field === "chapter") return "按章节筛选";
      if (this.mistakePicker.field === "section") return "按小节筛选";
      return "按题型筛选";
    },

    currentMistakePickerValue() {
      if (this.mistakePicker.field === "chapter") return this.mistakeFilter.chapterId;
      if (this.mistakePicker.field === "section") return this.mistakeFilter.sectionId;
      return this.mistakeFilter.type;
    },

    mistakePickerOptions() {
      const field = this.mistakePicker.field;
      const onlyWith = this.mistakePicker.onlyWithMistakes;

      if (field === "chapter") {
        const opts = [{ value: "all", label: "全部章节", sub: "", count: this.mistakeObjects.length }];
        (this.bank.chapters || []).forEach((ch) => {
          const count = this.mistakeObjects.filter((q) => q.chapterId === ch.id).length;
          if (!onlyWith || count > 0 || this.mistakeFilter.chapterId === ch.id) {
            opts.push({
              value: ch.id,
              label: ch.number + " " + ch.title,
              sub: ch.module || "",
              count
            });
          }
        });
        return opts;
      }

      if (field === "section") {
        const chId = this.mistakeFilter.chapterId;
        const baseList =
          chId === "all"
            ? this.mistakeObjects
            : this.mistakeObjects.filter((q) => q.chapterId === chId);
        const opts = [{ value: "all", label: "全部小节", sub: "", count: baseList.length }];

        (this.bank.chapters || []).forEach((ch) => {
          if (chId !== "all" && ch.id !== chId) return;
          (ch.sections || []).forEach((sec) => {
            const count = this.mistakeObjects.filter((q) => q.sectionId === sec.id).length;
            if (!onlyWith || count > 0 || this.mistakeFilter.sectionId === sec.id) {
              opts.push({
                value: sec.id,
                label: sec.number === "整章" ? ch.number + " " + sec.title : sec.number + " " + sec.title,
                sub: chId === "all" ? ch.number + " " + ch.title : "",
                count
              });
            }
          });
        });
        return opts;
      }

      // type picker: live counts scoped to current chapter & section filter
      const scopedList = this.mistakeObjects.filter((q) => {
        if (this.mistakeFilter.chapterId !== "all" && q.chapterId !== this.mistakeFilter.chapterId) return false;
        if (this.mistakeFilter.sectionId !== "all" && q.sectionId !== this.mistakeFilter.sectionId) return false;
        return true;
      });
      const defs = [
        { value: "all", label: "全部题型" },
        { value: "single", label: "单选题" },
        { value: "multiple", label: "多选题" },
        { value: "judge", label: "判断题" },
        { value: "blank", label: "填空题" }
      ];
      return defs.map((d) => ({
        value: d.value,
        label: d.label,
        count: d.value === "all" ? scopedList.length : scopedList.filter((q) => q.type === d.value).length
      }));
    },

    filteredMistakes() {
      return this.mistakeObjects.filter((q) => {
        if (this.mistakeFilter.chapterId !== "all" && q.chapterId !== this.mistakeFilter.chapterId) {
          return false;
        }
        if (this.mistakeFilter.sectionId !== "all" && q.sectionId !== this.mistakeFilter.sectionId) {
          return false;
        }
        if (this.mistakeFilter.type !== "all" && q.type !== this.mistakeFilter.type) {
          return false;
        }
        return true;
      });
    },

    mistakeSectionSummary() {
      const map = {};
      this.filteredMistakes.forEach((q) => {
        if (!map[q.sectionId]) {
          map[q.sectionId] = {
            chapterId: q.chapterId,
            chapterNumber: q.chapterNumber,
            chapterTitle: q.chapterTitle,
            sectionId: q.sectionId,
            sectionNumber: q.sectionNumber,
            sectionTitle: q.sectionTitle,
            count: 0
          };
        }
        map[q.sectionId].count++;
      });
      return Object.values(map);
    },

    searchedQuestions() {
      const kw = (this.search.keyword || "").trim().toLowerCase();
      return this.allQuestions.filter((q) => {
        if (this.search.scope === "fav" && !this.favorites.includes(q.id)) {
          return false;
        }
        if (!kw) return true;
        const text = [
          q.stem,
          q.explanation,
          ...(q.options || []).map((o) => o.key + "." + o.text)
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return text.includes(kw);
      });
    },

    typeStats() {
      const defs = [
        { type: "single", label: "单选题" },
        { type: "multiple", label: "多选题" },
        { type: "judge", label: "判断题" },
        { type: "blank", label: "填空题" }
      ];
      return defs.map((d) => {
        const list = this.allQuestions.filter((q) => q.type === d.type);
        const doneList = list.filter((q) => !!this.records[q.id]);
        const rightList = doneList.filter((q) => this.records[q.id] && this.records[q.id].isCorrect);
        const accuracy = doneList.length > 0 ? Math.round((rightList.length / doneList.length) * 100) : 0;
        return {
          ...d,
          total: list.length,
          done: doneList.length,
          accuracy
        };
      });
    },

    hasOpenOverlay() {
      return !!(
        this.lightboxSrc ||
        this.confirmModal.open ||
        this.backupModal.open ||
        this.sectionSheet.open ||
        this.mistakePicker.open ||
        this.quiz.showSheet
      );
    }
  },

  watch: {
    hasOpenOverlay(open) {
      document.documentElement.classList.toggle("modal-open", !!open);
    },
    currentTab(nextTab, prevTab) {
      if (nextTab === "quiz") {
        this.$nextTick(() => {
          this.attachPagerTouchMove();
          this.setTrackTransform("translate3d(-33.333333%, 0, 0)", false);
          this.resetQuizSlotScrolls();
        });
      } else if (prevTab === "quiz") {
        this.detachPagerTouchMove();
      }
    }
  },

  created() {
    // 非响应式高频状态容器（120Hz 拖动零 Vue  diff）
    this._clozeCache = Object.create(null);
    this._saveTimer = null;
    this._autoNextTimer = null;
    this._pager = {
      startX: 0,
      startY: 0,
      lastX: 0,
      lastTime: 0,
      velocityX: 0,
      dragX: 0,
      lock: null, // null | 'h' | 'v'
      tracking: false,
      animating: false,
      pendingDir: "stay",
      safetyTimer: null,
      viewportEl: null,
      boundTouchMove: null
    };

    this.buildQuestionIndex();
    this.loadState();
    this.syncAndroidNative();
    this.applyTheme();
    this.bindKeyboardEvents();
    this.bindAndroidBackHandler();
    this.bindLifecycleFlush();
  },

  beforeUnmount() {
    this.detachPagerTouchMove();
    this.cancelAutoNext();
    this.flushPendingSave();
  },

  methods: {
    buildQuestionIndex() {
      const list = [];
      const map = {};
      (this.bank.chapters || []).forEach((ch) => {
        (ch.sections || []).forEach((sec) => {
          (sec.questions || []).forEach((q, idx) => {
            const item = {
              ...q,
              chapterId: ch.id,
              chapterNumber: ch.number,
              chapterTitle: ch.title,
              sectionId: sec.id,
              sectionNumber: sec.number,
              sectionTitle: sec.title,
              seq: idx + 1
            };
            list.push(item);
            map[q.id] = item;
          });
        });
      });
      this.allQuestions = list;
      this.questionMap = map;
    },

    loadState() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        this.records = parsed.records || {};
        this.mistakes = (parsed.mistakes || []).filter((id) => !!this.questionMap[id]);
        this.favorites = (parsed.favorites || []).filter((id) => !!this.questionMap[id]);
        this.masteredKnowledge = Array.isArray(parsed.masteredKnowledge) ? parsed.masteredKnowledge : [];
        this.sectionCheckpoints =
          parsed.sectionCheckpoints && typeof parsed.sectionCheckpoints === "object"
            ? parsed.sectionCheckpoints
            : {};
        this.lastSession = parsed.lastSession || null;
        this.settings = Object.assign({}, this.settings, parsed.settings || {});
        if (![200, 320, 600].includes(Number(this.settings.autoNextDelay))) {
          this.settings.autoNextDelay = 320;
        }
      } catch (e) {
        console.warn("Load state error:", e);
      }
    },

    saveState() {
      if (this._saveTimer) {
        clearTimeout(this._saveTimer);
        this._saveTimer = null;
      }
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            records: this.records,
            mistakes: this.mistakes,
            favorites: this.favorites,
            masteredKnowledge: this.masteredKnowledge,
            sectionCheckpoints: this.sectionCheckpoints,
            lastSession: this.lastSession,
            settings: this.settings
          })
        );
      } catch (e) {
        console.warn("Save state error:", e);
      }
    },

    scheduleSaveState() {
      if (this._saveTimer) clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(() => {
        this._saveTimer = null;
        this.saveState();
      }, 120);
    },

    flushPendingSave() {
      if (this.currentTab === "quiz" && this.quiz.queue.length > 0) {
        this.syncCurrentCheckpoint(true);
      } else if (this._saveTimer) {
        this.saveState();
      }
    },

    bindLifecycleFlush() {
      window.addEventListener("pagehide", () => this.flushPendingSave());
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) this.flushPendingSave();
      });
    },

    syncAndroidNative() {
      const bridge = window.AndroidNative;
      if (!bridge) return;
      try {
        if (typeof bridge.getSafeTopDp === "function") {
          const top = bridge.getSafeTopDp();
          if (top > 0) document.documentElement.style.setProperty("--safe-top", top + "px");
        }
        if (typeof bridge.getSafeBottomDp === "function") {
          const bottom = bridge.getSafeBottomDp();
          if (bottom >= 0) document.documentElement.style.setProperty("--safe-bottom", bottom + "px");
        }
        if (typeof bridge.getRefreshRate === "function") {
          const hz = bridge.getRefreshRate();
          if (hz > 0) this.displayHz = hz;
        }
        if (typeof bridge.requestSyncInsets === "function") {
          bridge.requestSyncInsets();
        }
      } catch (e) {
        console.warn("AndroidNative sync skipped:", e);
      }
    },

    bindAndroidBackHandler() {
      window.__fitHandleBack = () => {
        if (this.lightboxSrc) {
          this.lightboxSrc = "";
          return true;
        }
        if (this.confirmModal.open) {
          this.confirmModal.open = false;
          return true;
        }
        if (this.backupModal.open) {
          this.backupModal.open = false;
          return true;
        }
        if (this.mistakePicker.open) {
          this.mistakePicker.open = false;
          return true;
        }
        if (this.sectionSheet.open) {
          this.sectionSheet.open = false;
          return true;
        }
        if (this.quiz.showSheet) {
          this.quiz.showSheet = false;
          return true;
        }
        if (this.currentTab === "quiz") {
          this.exitQuiz();
          return true;
        }
        if (this.currentTab !== "home") {
          this.currentTab = "home";
          window.scrollTo({ top: 0 });
          return true;
        }
        const now = Date.now();
        if (now - this.lastBackPressAt < 2000) {
          return false;
        }
        this.lastBackPressAt = now;
        this.showToast("再按一次返回键退出应用");
        return true;
      };
    },

    applyTheme() {
      const isDark = !!this.settings.darkMode;
      document.documentElement.classList.toggle("dark", isDark);
      const metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) {
        metaTheme.setAttribute("content", isDark ? "#000000" : "#EEF3FC");
      }
      if (window.AndroidNative && typeof window.AndroidNative.setTheme === "function") {
        try {
          window.AndroidNative.setTheme(isDark);
        } catch (e) {
          console.warn("AndroidNative.setTheme error:", e);
        }
      }
    },

    showToast(msg) {
      this.toastMessage = msg;
      if (this.toastTimer) clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => {
        this.toastMessage = "";
      }, 2000);
    },

    switchMainTab(tab) {
      this.currentTab = tab;
      window.scrollTo({ top: 0 });
    },

    toggleDarkMode() {
      this.settings.darkMode = !this.settings.darkMode;
      this.applyTheme();
      this.saveState();
    },

    toggleSetting(key) {
      this.settings[key] = !this.settings[key];
      this.saveState();
    },

    setAutoNextDelay(ms) {
      this.settings.autoNextDelay = ms;
      this.saveState();
    },

    toggleChapter(chId) {
      const idx = this.activeChapters.indexOf(chId);
      if (idx === -1) {
        this.activeChapters.push(chId);
      } else {
        this.activeChapters.splice(idx, 1);
      }
    },

    openFavoritesTab() {
      this.search.scope = "fav";
      this.currentTab = "search";
      window.scrollTo({ top: 0 });
    },

    getChapterTotalCount(chId) {
      return this.allQuestions.filter((q) => q.chapterId === chId).length;
    },

    getChapterDoneCount(chId) {
      return this.allQuestions.filter((q) => q.chapterId === chId && !!this.records[q.id]).length;
    },

    getSectionDoneCount(secId) {
      return this.allQuestions.filter((q) => q.sectionId === secId && !!this.records[q.id]).length;
    },

    getSectionRemainingCount(secId) {
      return this.allQuestions.filter((q) => q.sectionId === secId && !this.records[q.id]).length;
    },

    getSectionMistakeCount(secId) {
      return this.mistakeObjects.filter((q) => q.sectionId === secId).length;
    },

    getSectionProgress(secId) {
      const list = this.allQuestions.filter((q) => q.sectionId === secId);
      if (list.length === 0) return 0;
      const done = list.filter((q) => !!this.records[q.id]).length;
      return Math.round((done / list.length) * 100);
    },

    getSectionAccuracy(secId) {
      const done = this.allQuestions.filter((q) => q.sectionId === secId && !!this.records[q.id]);
      if (done.length === 0) return 0;
      const right = done.filter((q) => this.records[q.id] && this.records[q.id].isCorrect).length;
      return Math.round((right / done.length) * 100);
    },

    countByType(secId, type) {
      return this.allQuestions.filter((q) => q.sectionId === secId && q.type === type).length;
    },

    // =========================================================================
    // 考点学习与挖空默背模块
    // =========================================================================
    getSectionKnowledgeCount(secId) {
      const sec = this.knowledgeSections.find((s) => s.sectionId === secId);
      return sec && sec.cards ? sec.cards.length : 0;
    },

    openSectionKnowledge(secId) {
      this.sectionSheet.open = false;
      this.knowledge.sectionId = secId;
      this.knowledge.onlyUnmastered = false;
      this.currentTab = "knowledge";
      window.scrollTo({ top: 0 });
    },

    setKnowledgeStudyMode(mode) {
      this.knowledge.studyMode = mode;
      if (mode === "cloze") {
        this.knowledge.revealedTokens = {};
      }
    },

    parseClozeSegments(text) {
      if (!text) return [];
      if (this._clozeCache[text]) return this._clozeCache[text];
      const segments = [];
      const regex = /\{\{(.+?)\}\}/g;
      let lastIdx = 0;
      let match;
      while ((match = regex.exec(text)) !== null) {
        if (match.index > lastIdx) {
          segments.push({ type: "text", text: text.slice(lastIdx, match.index) });
        }
        segments.push({ type: "cloze", text: match[1] });
        lastIdx = match.index + match[0].length;
      }
      if (lastIdx < text.length) {
        segments.push({ type: "text", text: text.slice(lastIdx) });
      }
      this._clozeCache[text] = segments;
      return segments;
    },

    isClozeRevealed(tokenKey) {
      return !!this.knowledge.revealedTokens[tokenKey];
    },

    toggleCloze(tokenKey) {
      this.knowledge.revealedTokens[tokenKey] = !this.knowledge.revealedTokens[tokenKey];
    },

    getCardTokenKeys(card) {
      const keys = [];
      (card.points || []).forEach((pt, pIdx) => {
        this.parseClozeSegments(pt).forEach((seg, sIdx) => {
          if (seg.type === "cloze") keys.push(card.id + "_p" + pIdx + "_" + sIdx);
        });
      });
      if (card.table && card.table.rows) {
        card.table.rows.forEach((row, rIdx) => {
          row.forEach((cell, cIdx) => {
            this.parseClozeSegments(cell).forEach((seg, sIdx) => {
              if (seg.type === "cloze") {
                keys.push(card.id + "_t" + rIdx + "_" + cIdx + "_" + sIdx);
              }
            });
          });
        });
      }
      return keys;
    },

    isCardFullyRevealed(card) {
      const keys = this.getCardTokenKeys(card);
      if (keys.length === 0) return false;
      return keys.every((k) => !!this.knowledge.revealedTokens[k]);
    },

    toggleCardCloze(card) {
      const keys = this.getCardTokenKeys(card);
      const nextState = !this.isCardFullyRevealed(card);
      keys.forEach((k) => {
        this.knowledge.revealedTokens[k] = nextState;
      });
    },

    toggleAllClozeInView() {
      const nextState = !this.areAllVisibleClozeRevealed;
      this.filteredKnowledgeCards.forEach((card) => {
        this.getCardTokenKeys(card).forEach((k) => {
          this.knowledge.revealedTokens[k] = nextState;
        });
      });
    },

    isKnowledgeMastered(cardId) {
      return this.masteredKnowledge.includes(cardId);
    },

    toggleKnowledgeMastered(cardId) {
      const idx = this.masteredKnowledge.indexOf(cardId);
      if (idx === -1) {
        this.masteredKnowledge.push(cardId);
        this.showToast("已标记掌握该考点");
      } else {
        this.masteredKnowledge.splice(idx, 1);
      }
      this.saveState();
    },

    startKnowledgeQuiz(card) {
      const list = (card.validQuestionIds || []).map((id) => this.questionMap[id]).filter(Boolean);
      if (list.length === 0) {
        this.showToast("暂无关联原题");
        return;
      }
      const cpKey = "kp::" + card.id + "::practice";
      const cp = this.getValidCheckpointByKey(cpKey);
      if (cp) {
        this.startQuiz({
          title: "考点原题 · " + card.title,
          questions: cp.questions,
          startIndex: cp.index,
          mode: cp.mode || "practice",
          sessionResults: cp.sessionResults,
          checkpointKey: cpKey
        });
        return;
      }
      this.startQuiz({
        title: "考点原题 · " + card.title,
        questions: list,
        startIndex: 0,
        mode: "practice",
        checkpointKey: cpKey
      });
    },

    // =========================================================================
    // 按「小节 × 模式」断点持久化
    // =========================================================================
    buildCheckpointKey(secId, filterType, mode) {
      return "sec::" + secId + "::" + filterType + "::" + mode;
    },

    getValidCheckpointByKey(cpKey) {
      const cp = this.sectionCheckpoints && this.sectionCheckpoints[cpKey];
      if (!cp || !Array.isArray(cp.queueIds) || cp.queueIds.length === 0) return null;
      const questions = cp.queueIds.map((id) => this.questionMap[id]).filter(Boolean);
      if (questions.length === 0) return null;
      const hasProgress =
        (cp.index || 0) > 0 || (cp.sessionResults && Object.keys(cp.sessionResults).length > 0);
      if (!hasProgress) return null;
      return {
        ...cp,
        questions,
        index: Math.min(Math.max(0, cp.index || 0), questions.length - 1),
        sessionResults: cp.sessionResults && typeof cp.sessionResults === "object" ? { ...cp.sessionResults } : {}
      };
    },

    getSectionCheckpoint(secId, filterType, mode) {
      return this.getValidCheckpointByKey(this.buildCheckpointKey(secId, filterType, mode));
    },

    getSectionLatestCheckpoint(secId) {
      const prefix = "sec::" + secId + "::";
      let latest = null;
      Object.keys(this.sectionCheckpoints || {}).forEach((k) => {
        if (!k.startsWith(prefix)) return;
        const cp = this.getValidCheckpointByKey(k);
        if (!cp) return;
        if (!latest || (cp.updatedAt || 0) > (latest.updatedAt || 0)) {
          latest = cp;
        }
      });
      return latest;
    },

    getSheetModeSub(filterType, defaultText) {
      const sec = this.sectionSheet.section;
      if (!sec) return defaultText;
      const cp = this.getSectionCheckpoint(sec.id, filterType, this.sectionSheet.launchMode || "practice");
      if (!cp) return defaultText;
      if (this.sectionSheet.restartFresh) return "将从第 1 题重新开始";
      return "继续 · 第 " + (cp.index + 1) + "/" + cp.questions.length + " 题";
    },

    getSheetTypeChipLabel(type, baseName) {
      const sec = this.sectionSheet.section;
      if (!sec) return baseName;
      const total = this.countByType(sec.id, type);
      const cp = this.getSectionCheckpoint(sec.id, type, this.sectionSheet.launchMode || "practice");
      if (cp && !this.sectionSheet.restartFresh) {
        return baseName + " · 续第" + (cp.index + 1) + "题";
      }
      return baseName + " (" + total + ")";
    },

    syncCurrentCheckpoint(immediateSave = false) {
      if (!this.quiz.queue || this.quiz.queue.length === 0) return;
      const snapshot = {
        title: this.quiz.title,
        queueIds: this.quiz.queue.map((q) => q.id),
        index: this.quiz.currentIndex,
        mode: this.quiz.mode,
        sessionResults: { ...this.quiz.sessionResults },
        checkpointKey: this.quiz.checkpointKey || null,
        updatedAt: Date.now()
      };
      this.lastSession = snapshot;
      if (this.quiz.checkpointKey) {
        this.sectionCheckpoints[this.quiz.checkpointKey] = snapshot;
      }
      if (immediateSave) {
        this.saveState();
      } else {
        this.scheduleSaveState();
      }
    },

    openSectionSheet(ch, sec) {
      if (!sec || !sec.questions || sec.questions.length === 0) return;
      this.sectionSheet = {
        open: true,
        chapter: ch,
        section: sec,
        launchMode: "practice",
        restartFresh: false
      };
    },

    launchSection(filterType) {
      const sec = this.sectionSheet.section;
      const launchMode = this.sectionSheet.launchMode || "practice";
      const restartFresh = !!this.sectionSheet.restartFresh;
      if (!sec) return;
      this.sectionSheet.open = false;
      this.startSectionQuiz(sec.id, filterType, launchMode, restartFresh);
    },

    startQuiz(payload) {
      const title = payload.title;
      const questions = payload.questions;
      const startIndex = payload.startIndex || 0;
      const mode = payload.mode || "practice";
      const checkpointKey = payload.checkpointKey || null;
      const restoredResults =
        payload.sessionResults && typeof payload.sessionResults === "object"
          ? { ...payload.sessionResults }
          : {};

      if (!questions || questions.length === 0) {
        this.showToast("当前无可用题目");
        return;
      }

      this.cancelAutoNext();
      const clampedIdx = Math.min(Math.max(0, startIndex), questions.length - 1);
      const initialQ = questions[clampedIdx];
      const initialBlank =
        initialQ && initialQ.type === "blank" && restoredResults[initialQ.id]
          ? String(restoredResults[initialQ.id].userAnswer || "")
          : "";

      this.quiz = {
        title: title,
        mode: mode,
        checkpointKey: checkpointKey,
        queue: questions,
        currentIndex: clampedIdx,
        tempMultiSelected: [],
        tempBlankText: initialBlank,
        sessionResults: restoredResults,
        showSheet: false
      };

      if (this.currentTab !== "quiz") {
        this.previousTab = this.currentTab || "home";
      }
      this.currentTab = "quiz";
      this.syncCurrentCheckpoint(true);

      this.$nextTick(() => {
        this.attachPagerTouchMove();
        this.setTrackTransform("translate3d(-33.333333%, 0, 0)", false);
        this.resetQuizSlotScrolls();
      });
    },

    startSectionQuiz(secId, filterType, mode = "practice", restartFresh = false) {
      const secQuestions = this.allQuestions.filter((q) => q.sectionId === secId);
      if (secQuestions.length === 0) return;

      const cpKey = this.buildCheckpointKey(secId, filterType, mode);

      if (restartFresh) {
        delete this.sectionCheckpoints[cpKey];
      } else {
        const saved = this.getValidCheckpointByKey(cpKey);
        if (saved) {
          this.startQuiz({
            title: saved.title,
            questions: saved.questions,
            startIndex: saved.index,
            mode: saved.mode || mode,
            sessionResults: saved.sessionResults,
            checkpointKey: cpKey
          });
          return;
        }
      }

      let list = secQuestions;
      let label = "顺序练习";
      if (filterType === "unanswered") {
        list = secQuestions.filter((q) => !this.records[q.id]);
        label = "仅刷未做";
      } else if (filterType === "mistakes") {
        list = secQuestions.filter((q) => this.mistakes.includes(q.id));
        label = "本节错题";
      } else if (filterType === "single") {
        list = secQuestions.filter((q) => q.type === "single");
        label = "单选题";
      } else if (filterType === "multiple") {
        list = secQuestions.filter((q) => q.type === "multiple");
        label = "多选题";
      } else if (filterType === "judge") {
        list = secQuestions.filter((q) => q.type === "judge");
        label = "判断题";
      } else if (filterType === "blank") {
        list = secQuestions.filter((q) => q.type === "blank");
        label = "填空题";
      } else if (filterType === "random") {
        list = [...secQuestions].sort(() => Math.random() - 0.5);
        label = "随机乱序";
      }

      if (list.length === 0) {
        this.showToast("该分类下暂无题目");
        return;
      }

      let startIdx = 0;
      if (filterType === "all" && !restartFresh) {
        const firstUnanswered = list.findIndex((q) => !this.records[q.id]);
        if (firstUnanswered > 0) startIdx = firstUnanswered;
      }

      const first = secQuestions[0];
      const title = first.sectionNumber + " " + first.sectionTitle + " · " + label;
      this.startQuiz({
        title: title,
        questions: list,
        startIndex: startIdx,
        mode: mode,
        checkpointKey: cpKey
      });
    },

    resumeLastSession() {
      if (this.lastSession && this.lastSession.queueIds) {
        const list = this.lastSession.queueIds.map((id) => this.questionMap[id]).filter(Boolean);
        if (list.length > 0) {
          this.startQuiz({
            title: this.lastSession.title || "继续练习",
            questions: list,
            startIndex: this.lastSession.index || 0,
            mode: this.lastSession.mode || "practice",
            sessionResults: this.lastSession.sessionResults || {},
            checkpointKey: this.lastSession.checkpointKey || null
          });
          return;
        }
      }
      if (this.quickStartTarget) {
        this.startSectionQuiz(this.quickStartTarget.section.id, "all", "practice");
      }
    },

    setQuizMode(mode) {
      if (this.quiz.mode === mode) return;
      this.cancelAutoNext();
      this.quiz.mode = mode;
      this.syncCurrentCheckpoint(false);
    },

    openAnswerSheet() {
      this.cancelAutoNext();
      this.quiz.showSheet = true;
    },

    exitQuiz() {
      this.cancelAutoNext();
      if (this._pager.animating) {
        this.finishPagerTransition();
      }
      this.syncCurrentCheckpoint(true);
      this.currentTab = this.previousTab && this.previousTab !== "quiz" ? this.previousTab : "home";
      window.scrollTo({ top: 0 });
    },

    // =========================================================================
    // 120Hz 3-Slot GPU 跟手滑页引擎
    // =========================================================================
    attachPagerTouchMove() {
      const el = this.$refs.pagerViewport;
      if (!el || this._pager.viewportEl === el) return;
      this.detachPagerTouchMove();
      const handler = (e) => this.onPagerTouchMove(e);
      el.addEventListener("touchmove", handler, { passive: false });
      this._pager.viewportEl = el;
      this._pager.boundTouchMove = handler;
    },

    detachPagerTouchMove() {
      if (this._pager.viewportEl && this._pager.boundTouchMove) {
        this._pager.viewportEl.removeEventListener("touchmove", this._pager.boundTouchMove);
      }
      this._pager.viewportEl = null;
      this._pager.boundTouchMove = null;
    },

    setTrackTransform(cssVal, withTransition) {
      const el = this.$refs.pagerTrack;
      if (!el) return;
      el.style.transition = withTransition
        ? "transform 250ms cubic-bezier(0.22, 1, 0.36, 1)"
        : "none";
      el.style.transform = cssVal;
    },

    resetQuizSlotScrolls() {
      const vp = this.$refs.pagerViewport;
      if (!vp) return;
      const slots = vp.querySelectorAll(".quiz-slot");
      slots.forEach((s) => {
        s.scrollTop = 0;
      });
    },

    onPagerTouchStart(e) {
      if (!e.touches || e.touches.length !== 1) return;
      const tag = e.target && e.target.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (this._pager.animating) {
        this.finishPagerTransition();
      }
      const t = e.touches[0];
      const now = performance.now();
      this._pager.startX = t.clientX;
      this._pager.startY = t.clientY;
      this._pager.lastX = t.clientX;
      this._pager.lastTime = now;
      this._pager.velocityX = 0;
      this._pager.dragX = 0;
      this._pager.lock = null;
      this._pager.tracking = true;
    },

    onPagerTouchMove(e) {
      if (!this._pager.tracking || !e.touches || e.touches.length !== 1) return;
      const t = e.touches[0];
      const rawDx = t.clientX - this._pager.startX;
      const rawDy = t.clientY - this._pager.startY;

      if (this._pager.lock === null) {
        if (Math.abs(rawDx) < 8 && Math.abs(rawDy) < 8) return;
        if (Math.abs(rawDx) > Math.abs(rawDy) * 1.15) {
          this._pager.lock = "h";
          this.cancelAutoNext();
        } else {
          this._pager.lock = "v";
          return;
        }
      }

      if (this._pager.lock !== "h") return;
      if (e.cancelable) e.preventDefault();

      const now = performance.now();
      const dt = Math.max(1, now - this._pager.lastTime);
      const instantV = (t.clientX - this._pager.lastX) / dt;
      this._pager.velocityX = this._pager.velocityX * 0.35 + instantV * 0.65;
      this._pager.lastX = t.clientX;
      this._pager.lastTime = now;

      let dx = rawDx;
      const atStart = this.quiz.currentIndex === 0;
      const atEnd = this.quiz.currentIndex >= this.quiz.queue.length - 1;
      if (dx > 0 && atStart) {
        dx = Math.min(84, dx * 0.28);
      } else if (dx < 0 && atEnd) {
        dx = Math.max(-84, dx * 0.28);
      }

      this._pager.dragX = dx;
      this.setTrackTransform("translate3d(calc(-33.333333% + " + dx.toFixed(1) + "px), 0, 0)", false);
    },

    onPagerTouchEnd() {
      if (!this._pager.tracking) return;
      this._pager.tracking = false;
      if (this._pager.lock !== "h") {
        this._pager.lock = null;
        return;
      }

      const dx = this._pager.dragX;
      const vx = this._pager.velocityX;
      const vpWidth = (this.$refs.pagerViewport && this.$refs.pagerViewport.clientWidth) || 360;
      const threshold = Math.min(96, vpWidth * 0.22);
      const canPrev = this.quiz.currentIndex > 0;
      const canNext = this.quiz.currentIndex < this.quiz.queue.length - 1;

      let targetDir = "stay";
      if (canNext && (dx < -threshold || (vx < -0.32 && dx < -22))) {
        targetDir = "next";
      } else if (canPrev && (dx > threshold || (vx > 0.32 && dx > 22))) {
        targetDir = "prev";
      }
      this.commitPagerSnap(targetDir);
    },

    onPagerTouchCancel() {
      if (!this._pager.tracking) return;
      this._pager.tracking = false;
      if (this._pager.lock === "h") {
        this.commitPagerSnap("stay");
      } else {
        this._pager.lock = null;
      }
    },

    animateSlideTo(dir, keepAutoPending = false) {
      if (!keepAutoPending) {
        this.cancelAutoNext();
      }
      if (this._pager.animating) {
        this.finishPagerTransition();
      }
      if (dir === "prev" && this.quiz.currentIndex <= 0) return;
      if (dir === "next" && this.quiz.currentIndex >= this.quiz.queue.length - 1) return;

      const el = this.$refs.pagerTrack;
      if (!el) {
        this.jumpToQuestion(this.quiz.currentIndex + (dir === "next" ? 1 : -1));
        return;
      }
      this.setTrackTransform("translate3d(-33.333333%, 0, 0)", false);
      // Force single layout flush so transition starts cleanly from middle slot
      void el.offsetWidth;
      this.commitPagerSnap(dir);
    },

    commitPagerSnap(dir) {
      if (this._pager.safetyTimer) {
        clearTimeout(this._pager.safetyTimer);
        this._pager.safetyTimer = null;
      }
      if (dir === "stay" && Math.abs(this._pager.dragX) < 0.8) {
        this._pager.animating = false;
        this._pager.pendingDir = "stay";
        this._pager.dragX = 0;
        this._pager.lock = null;
        this.setTrackTransform("translate3d(-33.333333%, 0, 0)", false);
        return;
      }

      this._pager.animating = true;
      this._pager.pendingDir = dir;
      const targetTransform =
        dir === "prev"
          ? "translate3d(0%, 0, 0)"
          : dir === "next"
            ? "translate3d(-66.666667%, 0, 0)"
            : "translate3d(-33.333333%, 0, 0)";

      this.setTrackTransform(targetTransform, true);
      this._pager.safetyTimer = setTimeout(() => {
        this.finishPagerTransition();
      }, 290);
    },

    onPagerTransitionEnd(e) {
      if (e.target !== this.$refs.pagerTrack || e.propertyName !== "transform") return;
      this.finishPagerTransition();
    },

    finishPagerTransition() {
      if (this._pager.safetyTimer) {
        clearTimeout(this._pager.safetyTimer);
        this._pager.safetyTimer = null;
      }
      if (!this._pager.animating) return;

      const dir = this._pager.pendingDir;
      this._pager.animating = false;
      this._pager.pendingDir = "stay";
      this._pager.dragX = 0;
      this._pager.lock = null;

      if (dir === "next" || dir === "prev") {
        this.autoNextPendingId = null;
        const nextIdx = this.quiz.currentIndex + (dir === "next" ? 1 : -1);
        if (nextIdx >= 0 && nextIdx < this.quiz.queue.length) {
          this.quiz.currentIndex = nextIdx;
          this.quiz.tempMultiSelected = [];
          const nextQ = this.quiz.queue[nextIdx];
          const existing = nextQ && this.quiz.sessionResults[nextQ.id];
          this.quiz.tempBlankText =
            nextQ && nextQ.type === "blank" && existing ? String(existing.userAnswer || "") : "";
        }
        this.$nextTick(() => {
          this.setTrackTransform("translate3d(-33.333333%, 0, 0)", false);
          this.resetQuizSlotScrolls();
        });
        this.syncCurrentCheckpoint(false);
      } else {
        this.setTrackTransform("translate3d(-33.333333%, 0, 0)", false);
      }
    },

    cancelAutoNext() {
      if (this._autoNextTimer) {
        clearTimeout(this._autoNextTimer);
        this._autoNextTimer = null;
      }
      this.autoNextPendingId = null;
    },

    // =========================================================================
    // 答题逻辑（支持 3-Slot 独立渲染 + 自动跳题流光反馈）
    // =========================================================================
    getSessionResultFor(q) {
      if (!q) return null;
      return this.quiz.sessionResults[q.id] || null;
    },

    isQuestionRevealedFor(q) {
      if (!q) return false;
      return this.quiz.mode === "memorize" || !!this.quiz.sessionResults[q.id];
    },

    shouldShowAnalysisFor(q) {
      if (!this.isQuestionRevealedFor(q)) return false;
      // 自动跳题倒计时与滑出期间抑制解析卡片突兀弹出，防止布局抖动
      if (this.autoNextPendingId && q && this.autoNextPendingId === q.id) {
        return false;
      }
      return true;
    },

    getAnswerSheetItemState(q) {
      const ses = this.quiz.sessionResults[q.id];
      if (ses) return ses.isCorrect ? "correct" : "wrong";
      const rec = this.records[q.id];
      if (rec) return rec.isCorrect ? "correct" : "wrong";
      return "";
    },

    getOptionClassFor(q, key, isCurrentSlot = true) {
      if (!q) return "";
      const isMulti = q.type === "multiple";
      const revealed = this.isQuestionRevealedFor(q);

      if (!revealed) {
        if (isCurrentSlot && isMulti && this.quiz.tempMultiSelected.includes(key)) {
          return "selected";
        }
        return "";
      }

      const correctSet = new Set(Array.isArray(q.answer) ? q.answer : [q.answer]);
      const res = this.getSessionResultFor(q);
      const userSet = new Set(
        res ? (Array.isArray(res.userAnswer) ? res.userAnswer : [res.userAnswer]) : []
      );

      if (this.quiz.mode === "memorize" || !res) {
        return correctSet.has(key) ? "correct" : "";
      }

      if (correctSet.has(key) && userSet.has(key)) {
        return "correct";
      }
      if (correctSet.has(key) && !userSet.has(key)) {
        return isMulti ? "missed" : "correct";
      }
      if (!correctSet.has(key) && userSet.has(key)) {
        return "wrong";
      }
      return "";
    },

    getOptionStatusLabelFor(q, key, isCurrentSlot = true) {
      if (!this.isQuestionRevealedFor(q)) return "";
      const cls = this.getOptionClassFor(q, key, isCurrentSlot);
      if (cls === "correct") return "正确";
      if (cls === "wrong") return "错选";
      if (cls === "missed") return "漏选";
      return "";
    },

    onSelectOption(key) {
      const q = this.currentQuestion;
      if (!q || this.isQuestionRevealed) return;

      if (q.type === "single" || q.type === "judge") {
        const isCorrect = key === q.answer;
        this.commitAnswer(q, key, isCorrect);
      } else if (q.type === "multiple") {
        const pos = this.quiz.tempMultiSelected.indexOf(key);
        if (pos === -1) {
          this.quiz.tempMultiSelected.push(key);
          this.quiz.tempMultiSelected.sort();
        } else {
          this.quiz.tempMultiSelected.splice(pos, 1);
        }
      }
    },

    submitMultipleAnswer() {
      const q = this.currentQuestion;
      if (!q || q.type !== "multiple") return;
      if (this.quiz.tempMultiSelected.length === 0) {
        this.showToast("请至少选择一个选项");
        return;
      }
      const userStr = [...this.quiz.tempMultiSelected].sort().join("");
      const ansStr = (Array.isArray(q.answer) ? [...q.answer] : [q.answer]).sort().join("");
      const isCorrect = userStr === ansStr;
      this.commitAnswer(q, [...this.quiz.tempMultiSelected], isCorrect);
    },

    submitBlankAnswer() {
      const q = this.currentQuestion;
      if (!q || q.type !== "blank" || this.isQuestionRevealed) return;
      const raw = (this.quiz.tempBlankText || "").trim();
      if (!raw) {
        this.showToast("请输入填空答案");
        return;
      }
      const normUser = raw.replace(/\s+/g, "").toLowerCase();
      const accepted = (q.acceptedAnswers || [q.answer]).map((a) =>
        String(a).replace(/\s+/g, "").toLowerCase()
      );
      const isCorrect = accepted.includes(normUser);
      this.commitAnswer(q, raw, isCorrect);
    },

    revealBlankAnswerDirectly() {
      const q = this.currentQuestion;
      if (!q || q.type !== "blank") return;
      this.commitAnswer(q, "未填（查看答案）", false);
    },

    commitAnswer(q, userAnswer, isCorrect) {
      this.quiz.sessionResults[q.id] = {
        userAnswer: userAnswer,
        isCorrect: isCorrect
      };

      this.records[q.id] = {
        userAnswer: userAnswer,
        isCorrect: isCorrect,
        updatedAt: Date.now()
      };

      if (!isCorrect) {
        if (!this.mistakes.includes(q.id)) {
          this.mistakes.push(q.id);
        }
      } else if (this.settings.autoRemoveMistake) {
        const idx = this.mistakes.indexOf(q.id);
        if (idx !== -1) this.mistakes.splice(idx, 1);
      }

      this.syncCurrentCheckpoint(false);

      const hasNext = this.quiz.currentIndex < this.quiz.queue.length - 1;
      if (isCorrect && this.settings.autoNextOnCorrect && hasNext) {
        this.cancelAutoNext();
        this.autoNextPendingId = q.id;
        const delay = Number(this.settings.autoNextDelay) || 320;
        this._autoNextTimer = setTimeout(() => {
          this._autoNextTimer = null;
          if (
            this.currentTab === "quiz" &&
            this.currentQuestion &&
            this.currentQuestion.id === q.id &&
            this.quiz.currentIndex < this.quiz.queue.length - 1
          ) {
            this.animateSlideTo("next", true);
          } else {
            this.autoNextPendingId = null;
          }
        }, delay);
      } else if (isCorrect && !hasNext && this.quiz.queue.length > 1) {
        this.showToast("已完成本组最后一题");
      }
    },

    resetCurrentQuestion() {
      const q = this.currentQuestion;
      if (!q) return;
      this.cancelAutoNext();
      delete this.quiz.sessionResults[q.id];
      this.quiz.tempMultiSelected = [];
      this.quiz.tempBlankText = "";
      this.syncCurrentCheckpoint(false);
    },

    prevQuestion() {
      this.animateSlideTo("prev");
    },

    nextQuestion() {
      this.animateSlideTo("next");
    },

    jumpToQuestion(idx) {
      if (idx < 0 || idx >= this.quiz.queue.length) return;
      this.cancelAutoNext();
      if (this._pager.animating) {
        this.finishPagerTransition();
      }
      this.quiz.currentIndex = idx;
      this.quiz.tempMultiSelected = [];
      const targetQ = this.quiz.queue[idx];
      const existing = targetQ && this.quiz.sessionResults[targetQ.id];
      this.quiz.tempBlankText =
        targetQ && targetQ.type === "blank" && existing ? String(existing.userAnswer || "") : "";
      this.quiz.showSheet = false;
      this.syncCurrentCheckpoint(false);
      this.$nextTick(() => {
        this.setTrackTransform("translate3d(-33.333333%, 0, 0)", false);
        this.resetQuizSlotScrolls();
      });
    },

    // =========================================================================
    // 错题本自定义筛选抽屉
    // =========================================================================
    openMistakePicker(field) {
      this.mistakePicker.field = field;
      this.mistakePicker.open = true;
    },

    selectMistakePickerOption(value) {
      const field = this.mistakePicker.field;
      if (field === "chapter") {
        this.mistakeFilter.chapterId = value;
        this.mistakeFilter.sectionId = "all";
      } else if (field === "section") {
        this.mistakeFilter.sectionId = value;
      } else if (field === "type") {
        this.mistakeFilter.type = value;
      }
      this.mistakePicker.open = false;
    },

    resetMistakeFilters() {
      this.mistakeFilter.chapterId = "all";
      this.mistakeFilter.sectionId = "all";
      this.mistakeFilter.type = "all";
    },

    isFavorited(qid) {
      return !!qid && this.favorites.includes(qid);
    },

    toggleFavorite(qid) {
      if (!qid) return;
      const idx = this.favorites.indexOf(qid);
      if (idx === -1) {
        this.favorites.push(qid);
        this.showToast("已收藏");
      } else {
        this.favorites.splice(idx, 1);
        this.showToast("已取消收藏");
      }
      this.saveState();
    },

    removeMistake(qid) {
      const idx = this.mistakes.indexOf(qid);
      if (idx !== -1) {
        this.mistakes.splice(idx, 1);
        this.saveState();
        this.showToast("已移出错题本");
      }
    },

    startFilteredMistakesQuiz() {
      if (this.filteredMistakes.length === 0) return;
      this.startQuiz({
        title: "错题重刷",
        questions: [...this.filteredMistakes],
        startIndex: 0
      });
    },

    startMistakesBySection(secId) {
      const list = this.mistakeObjects.filter((q) => q.sectionId === secId);
      if (list.length === 0) return;
      const first = list[0];
      this.startQuiz({
        title: first.chapterNumber + "·" + first.sectionNumber + " 错题专练",
        questions: list,
        startIndex: 0
      });
    },

    openMistakeQuestion(idx) {
      this.startQuiz({
        title: "错题本练习",
        questions: [...this.filteredMistakes],
        startIndex: idx
      });
    },

    formatAnswer(val) {
      if (val === undefined || val === null) return "";
      return Array.isArray(val) ? val.join("") : String(val);
    },

    openConfirm(title, message, onConfirm) {
      this.confirmModal = {
        open: true,
        title: title,
        message: message,
        onConfirm: onConfirm
      };
    },

    executeConfirm() {
      const fn = this.confirmModal.onConfirm;
      this.confirmModal.open = false;
      if (typeof fn === "function") fn();
    },

    clearRecords() {
      this.openConfirm(
        "清空做题记录",
        "确定清空所有已做题目的答题进度与各章节断点吗？（错题本、收藏与考点掌握记录将保留）",
        () => {
          this.records = {};
          this.lastSession = null;
          this.sectionCheckpoints = {};
          this.saveState();
          this.showToast("已清空做题记录与断点");
        }
      );
    },

    clearMistakes() {
      this.openConfirm(
        "清空错题本",
        "确定清空错题本中收录的所有题目吗？此操作不可撤销。",
        () => {
          this.mistakes = [];
          this.saveState();
          this.showToast("已清空错题本");
        }
      );
    },

    buildBackupPayload() {
      return JSON.stringify(
        {
          app: "FIT",
          version: 2,
          exportedAt: new Date().toISOString(),
          records: this.records,
          mistakes: this.mistakes,
          favorites: this.favorites,
          masteredKnowledge: this.masteredKnowledge,
          sectionCheckpoints: this.sectionCheckpoints,
          settings: this.settings
        },
        null,
        2
      );
    },

    exportBackupFile() {
      const payload = this.buildBackupPayload();
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const filename = "fit-backup-" + stamp + ".json";
      try {
        const blob = new Blob([payload], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        this.showToast("已触发文件导出：" + filename);
      } catch (e) {
        this.openBackupTextModal("export");
      }
    },

    openBackupTextModal(mode) {
      this.backupModal = {
        open: true,
        mode: mode,
        text: mode === "export" ? this.buildBackupPayload() : ""
      };
    },

    switchBackupModalMode(mode) {
      this.backupModal.mode = mode;
      this.backupModal.text = mode === "export" ? this.buildBackupPayload() : "";
    },

    copyBackupText() {
      const text = this.backupModal.text;
      if (!text) return;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard
          .writeText(text)
          .then(() => this.showToast("备份内容已复制到剪贴板"))
          .catch(() => this.fallbackCopyText(text));
      } else {
        this.fallbackCopyText(text);
      }
    },

    fallbackCopyText(text) {
      try {
        const el = document.createElement("textarea");
        el.value = text;
        el.style.position = "fixed";
        el.style.opacity = "0";
        document.body.appendChild(el);
        el.select();
        document.execCommand("copy");
        document.body.removeChild(el);
        this.showToast("备份内容已复制");
      } catch (e) {
        this.showToast("复制失败，请手动全选文本框复制");
      }
    },

    triggerFileImport() {
      if (this.$refs.backupFileInput) {
        this.$refs.backupFileInput.value = "";
        this.$refs.backupFileInput.click();
      }
    },

    onImportBackupFile(e) {
      const file = e.target && e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        this.applyBackupPayload(ev.target.result);
      };
      reader.onerror = () => {
        this.showToast("读取备份文件失败");
      };
      reader.readAsText(file, "utf-8");
    },

    applyBackupText() {
      this.applyBackupPayload(this.backupModal.text);
    },

    applyBackupPayload(rawText) {
      try {
        const parsed = JSON.parse((rawText || "").trim());
        if (!parsed || typeof parsed !== "object" || typeof parsed.records !== "object") {
          this.showToast("备份格式无效：缺少做题记录字段");
          return;
        }
        const nextRecords = {};
        Object.keys(parsed.records || {}).forEach((qid) => {
          if (this.questionMap[qid]) {
            nextRecords[qid] = parsed.records[qid];
          }
        });
        const nextMistakes = Array.isArray(parsed.mistakes)
          ? parsed.mistakes.filter((id) => !!this.questionMap[id])
          : [];
        const nextFavorites = Array.isArray(parsed.favorites)
          ? parsed.favorites.filter((id) => !!this.questionMap[id])
          : [];

        this.records = nextRecords;
        this.mistakes = [...new Set(nextMistakes)];
        this.favorites = [...new Set(nextFavorites)];
        if (Array.isArray(parsed.masteredKnowledge)) {
          this.masteredKnowledge = [...new Set(parsed.masteredKnowledge)];
        }
        if (parsed.sectionCheckpoints && typeof parsed.sectionCheckpoints === "object") {
          this.sectionCheckpoints = parsed.sectionCheckpoints;
        }
        if (parsed.settings && typeof parsed.settings === "object") {
          this.settings = Object.assign({}, this.settings, parsed.settings);
          this.applyTheme();
        }
        this.saveState();
        this.backupModal.open = false;
        this.showToast(
          "已恢复 " + Object.keys(this.records).length + " 条记录、" + this.mistakes.length + " 道错题"
        );
      } catch (err) {
        this.showToast("JSON 解析失败，请检查备份内容是否完整");
      }
    },

    bindKeyboardEvents() {
      window.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          if (this.lightboxSrc) {
            this.lightboxSrc = "";
            return;
          }
          if (this.confirmModal.open) {
            this.confirmModal.open = false;
            return;
          }
          if (this.backupModal.open) {
            this.backupModal.open = false;
            return;
          }
          if (this.mistakePicker.open) {
            this.mistakePicker.open = false;
            return;
          }
          if (this.sectionSheet.open) {
            this.sectionSheet.open = false;
            return;
          }
          if (this.quiz.showSheet) {
            this.quiz.showSheet = false;
            return;
          }
        }

        if (this.currentTab !== "quiz" || this.quiz.showSheet || this.lightboxSrc) return;
        if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;

        const key = e.key.toUpperCase();
        if (["A", "B", "C", "D"].includes(key)) {
          this.onSelectOption(key);
        } else if (e.key === "ArrowLeft") {
          this.prevQuestion();
        } else if (e.key === "ArrowRight") {
          this.nextQuestion();
        } else if (e.key === "Enter") {
          const q = this.currentQuestion;
          if (q && q.type === "multiple" && !this.isQuestionRevealed) {
            this.submitMultipleAnswer();
          }
        }
      });
    }
  }
});

app.mount("#app");
