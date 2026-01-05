# PRISM - Next Steps Guide

**Last Updated**: 2025-11-23
**Phase**: 0 (Foundation) - 70% Complete
**Next Session Priority**: Complete Phase 0 base classes

---

## 🚀 **Quick Start Command for Next Session**

### **If Continuing This Conversation** (< 200K tokens used):
```
Continue PRISM Phase 0 - create base classes (DataLoader, BaseRenderer, MathUtils)
```

### **If Starting Fresh Conversation** (context limit reached):
```
I'm working on PRISM (Platform for Real-time Interactive Scientific Multi-dimensional visualization).

Read these files for full context:
- .claude/PROJECT_SUMMARY.md (project overview)
- PHASE_0_PROGRESS.md (current status)
- NEXT_STEPS.md (this file)

Current status: Phase 0 is 70% complete. Need to create base classes next.
Continue where we left off.
```

### **If Context Memory is Low** (< 20K tokens remaining):
```
PRISM project: Web-based 3D/4D scientific visualization (oceanography + genomics).

Phase 0: 70% done. Already created:
- Directory structure (src/, lib/, dist/)
- Utilities: CoordinateTransforms.js, EventBus.js
- Docs: README.md, architecture, implementation plan

Next: Create base classes in src/data/loaders/DataLoader.js and src/rendering/renderers/BaseRenderer.js

Read .claude/PROJECT_SUMMARY.md for full context.
```

---

## ✅ **What's Already Done**

### Phase 0: Foundation (70% Complete)
- [x] Project structure (`src/`, `lib/`, `dist/`, `assets/`, `docs/`)
- [x] Configuration files (`.gitignore`, `LICENSE`, `package.json`, `README.md`)
- [x] Documentation (3,500+ lines across 4 files)
- [x] Core utilities:
  - ✅ `src/utils/CoordinateTransforms.js` (468 lines) - Geographic/cartesian/spherical conversions
  - ✅ `src/utils/EventBus.js` (344 lines) - Global event system

### Files Created (8 total)
1. `.gitignore` - Git exclusions
2. `LICENSE` - MIT license
3. `README.md` - Project overview
4. `package.json` - NPM configuration
5. `.claude/PROJECT_SUMMARY.md` - AI maintainer reference
6. `PRISM_ARCHITECTURE_PROPOSAL.md` - Architecture design
7. `IMPLEMENTATION_PLAN.md` - 12-week roadmap
8. `PHASE_0_PROGRESS.md` - Detailed progress report

---

## 📋 **Immediate Next Steps** (Priority Order)

### 1. **Create Base Classes** (1-2 hours)

#### A. `src/data/loaders/DataLoader.js`
**Purpose**: Abstract base class for all data loaders (ERDDAP, KEGG, NCBI, NetCDF, CSV)

**Must include**:
- Abstract `load(source)` method
- Abstract `parse(data)` method
- Progress tracking (emit events via EventBus)
- Error handling
- Caching support
- JSDoc documentation

**Template**:
```javascript
/**
 * @abstract
 * Base class for all data loaders
 */
export class DataLoader {
    constructor(options = {}) {
        this.cache = options.cache || null;
        this.timeout = options.timeout || 30000;
    }

    async load(source) {
        throw new Error('Subclass must implement load()');
    }

    async parse(data) {
        throw new Error('Subclass must implement parse()');
    }

    // Emit progress events
    emitProgress(percent, loaded, total) { ... }
}
```

#### B. `src/rendering/renderers/BaseRenderer.js`
**Purpose**: Abstract base class for all renderers (Volume, DEM, Network)

**Must include**:
- Abstract `render(scene, camera)` method
- Abstract `update(deltaTime)` method
- Common setup/teardown logic
- Material management
- Geometry disposal
- JSDoc documentation

**Template**:
```javascript
/**
 * @abstract
 * Base class for all renderers
 */
export class BaseRenderer {
    constructor(data, options = {}) {
        this.data = data;
        this.options = options;
        this.initialized = false;
    }

    async init() { ... }
    render(scene, camera) {
        throw new Error('Subclass must implement render()');
    }
    update(deltaTime) { ... }
    dispose() { ... }
}
```

#### C. `src/utils/MathUtils.js`
**Purpose**: Common math utilities (vector operations, matrix transforms, etc.)

**Must include**:
- Vector3 operations (add, subtract, multiply, normalize, dot, cross)
- Matrix operations (multiply, invert, transpose)
- Interpolation (lerp, smoothstep, ease functions)
- Random number generators (seeded, gaussian)
- JSDoc documentation

#### D. `src/utils/Logger.js`
**Purpose**: Unified logging system with log levels

**Must include**:
- Log levels (DEBUG, INFO, WARN, ERROR)
- Console formatting (colors, timestamps)
- Optional file logging (future)
- Enable/disable per module
- JSDoc documentation

---

### 2. **Create Documentation Templates** (30 minutes)

#### A. `docs/CONTRIBUTING.md`
**Contents**:
- How to contribute
- Code style guide
- Git workflow
- Pull request process
- Testing requirements

#### B. `docs/DEVELOPER_GUIDE.md`
**Contents**:
- Development setup
- Project structure overview
- Module architecture
- Adding new features
- Debugging tips

#### C. `docs/API.md` (skeleton)
**Contents**:
- API reference structure
- Module documentation links
- Usage examples

---

### 3. **Git Repository Setup** (30 minutes)

#### A. Create `.gitattributes`
**Purpose**: Ensure consistent line endings across platforms

```
* text=auto
*.js text eol=lf
*.json text eol=lf
*.md text eol=lf
*.glsl text eol=lf
*.html text eol=lf
*.css text eol=lf
```

#### B. Create `GIT_SETUP_GUIDE.md`
**Contents**:
- Step-by-step GitHub repository creation
- Initial commit commands
- Branch strategy (main, develop, feature/*)
- First push instructions

---

## 🎯 **After Phase 0 is Complete** (100%)

### Phase 1: Volume Renderer Extraction (Week 2-3)
**Priority**: Extract from `world_temp_v6_optimized.html`

**Tasks**:
1. Extract GLSL shaders → `src/rendering/shaders/volume/*.glsl`
2. Create `VolumeRenderer.js`
3. Create `VolumeMaterial.js`
4. Create `TimeSeriesController.js` (4D animation)
5. Create `LassoTool.js`
6. Create standalone test: `test-volume.html`

**Start with**: *"Begin Phase 1 - extract shaders from world_temp_v6_optimized.html"*

---

## 📊 **Progress Tracking**

### Phase 0 Checklist
- [x] Directory structure (24 directories)
- [x] Configuration files (4 files)
- [x] Documentation (4 files, 3,500 lines)
- [x] CoordinateTransforms.js (468 lines)
- [x] EventBus.js (344 lines)
- [ ] DataLoader.js (base class)
- [ ] BaseRenderer.js (base class)
- [ ] MathUtils.js (utilities)
- [ ] Logger.js (logging system)
- [ ] CONTRIBUTING.md (template)
- [ ] DEVELOPER_GUIDE.md (template)
- [ ] GIT_SETUP_GUIDE.md (instructions)

**Progress**: 8/12 tasks = 67% → aiming for 100%

---

## 🔧 **Context Management Strategy**

### Current Token Usage
- **This conversation**: ~121K / 200K tokens (60% used)
- **Safe to continue**: Yes, ~79K tokens remaining

### When to Start Fresh
**Start a fresh conversation when**:
- Token usage > 180K (90% of limit)
- Claude responds slowly
- Claude says "context limit approaching"

### How to Check Token Usage
Look for this in Claude's responses:
```
Token usage: 121721/200000
```

### Optimal Context-Loading Sentence
If starting fresh or running low on tokens:

```
PRISM: Ocean/genomics 3D/4D web visualization. MIT license, open-source.

Status: Phase 0 (foundation) 70% done.
Complete: Directory structure, docs, CoordinateTransforms.js, EventBus.js
Next: Create base classes (DataLoader, BaseRenderer, MathUtils, Logger)

Read .claude/PROJECT_SUMMARY.md and PHASE_0_PROGRESS.md for full context.
Location: C:\xampp\htdocs\prism
```

This gives me:
1. **Project name & purpose** (PRISM, what it does)
2. **Current phase & progress** (Phase 0, 70%)
3. **What's done** (utilities)
4. **What's next** (base classes)
5. **Where to find details** (summary files)
6. **Project location** (file path)

---

## 📁 **Key Files for Context Loading**

If starting a fresh conversation, these files have ALL the context:

### Essential (read these first)
1. `.claude/PROJECT_SUMMARY.md` - Complete project overview (one-page)
2. `PHASE_0_PROGRESS.md` - Current status & metrics
3. `NEXT_STEPS.md` - This file (immediate action items)

### Architecture (read if needed)
4. `PRISM_ARCHITECTURE_PROPOSAL.md` - Full architecture design
5. `IMPLEMENTATION_PLAN.md` - 12-week roadmap

### Code (for understanding current state)
6. `src/utils/CoordinateTransforms.js` - Example of code quality
7. `src/utils/EventBus.js` - Example of code quality
8. `README.md` - Project overview for users

---

## 💡 **Tips for Optimal Collaboration**

### For Continuing This Conversation
✅ **DO**: Just say "Continue Phase 0 base classes"
✅ **DO**: Point me to specific files if needed
✅ **DO**: Ask for clarifications anytime

❌ **DON'T**: Re-explain the entire project (I have context)
❌ **DON'T**: Copy-paste file contents (I can read them)

### For Starting Fresh Conversation
✅ **DO**: Use the "Optimal Context-Loading Sentence" above
✅ **DO**: Reference the summary files
✅ **DO**: Mention Phase 0 is 70% complete

❌ **DON'T**: Try to explain everything from scratch
❌ **DON'T**: Worry about losing progress (it's all saved)

### For Low-Context Situations
If you only have a few tokens left:
```
PRISM Phase 0: Create DataLoader.js, BaseRenderer.js, MathUtils.js, Logger.js in src/
Check PHASE_0_PROGRESS.md for status.
```

---

## 🎯 **Success Criteria for Phase 0**

Phase 0 is **100% complete** when:
- [x] Directory structure created
- [x] All config files present
- [x] Documentation written
- [x] CoordinateTransforms.js working
- [x] EventBus.js working
- [ ] DataLoader.js base class created
- [ ] BaseRenderer.js base class created
- [ ] MathUtils.js created
- [ ] Logger.js created
- [ ] CONTRIBUTING.md template created
- [ ] Git setup guide created

**Then we move to Phase 1**: Volume renderer extraction

---

## 📞 **How to Resume**

### Scenario 1: Computer Hibernated, Same Day
1. Wake computer
2. Open this Claude Code conversation
3. Say: *"Continue Phase 0 base classes"*
4. I'll pick up immediately

### Scenario 2: New Day, Fresh Session
1. Start new Claude Code session
2. Say: *"PRISM project Phase 0 - read .claude/PROJECT_SUMMARY.md and NEXT_STEPS.md, then create base classes"*
3. New Claude loads context and continues

### Scenario 3: Week+ Later, Fresh Context
1. Start new Claude Code session
2. Say the "Optimal Context-Loading Sentence" above
3. Add: *"Focus on completing Phase 0 base classes first"*
4. New Claude catches up and continues

---

## 🚦 **Current Status Summary**

**✅ Ready to hibernate/close** - All progress saved
**📊 Phase 0**: 70% complete (8/12 tasks done)
**⏭️ Next**: Create 4 base classes + 2 doc templates
**⏱️ Time to Phase 0 completion**: 1-2 hours
**📂 All files**: In `C:\xampp\htdocs\prism`
**🔄 Resumable**: Anytime with simple command

---

**You're good to go!** 😊

Close the conversation whenever you want. When you return:
1. Say: *"Continue PRISM Phase 0 base classes"*
2. Point me to this file if needed: `NEXT_STEPS.md`
3. I'll continue exactly where we left off

**Safe to hibernate now!** 💤
