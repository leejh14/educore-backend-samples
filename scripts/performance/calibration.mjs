import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { REPORT_ROOT, PROJECT_ROOT } from './config.mjs';
import { calculateInjectedLatencyConfidence, evaluateExperiment } from './confidence.mjs';
import { runExperiment, MEASUREMENT_TARGET_STABLE_WINDOW } from './experiment.mjs';
import { calculateExperimentQuality, calculateQualityAdjustedEvaluation } from './measurement-quality.mjs';
import { calculateRegression, calculateStatistics, checkEqualValues, checkNonnegative } from './statistics.mjs';

const INVALID_CALIBRATION = 'Invalid calibration configuration';
const DEFAULT_VALIDATION_ROUNDS = 20;
const DEFAULT_CONTROL_WORK_PERCENT = 10;
const DEFAULT_DETECTABLE_EFFECT_PERCENT = 10;
const EFFECT_TOLERANCE_PERCENT = 2;
const MAX_CONTROL_PILOTS = 3;
const DEFAULT_CONTROL_PILOT_ROUNDS = 10;
const DEFAULT_MINIMUM_ROUNDS = 10;
const DEFAULT_CONFIDENCE = 0.95;
const DEFAULT_RESAMPLES = 5000;
const DEFAULT_SEED = 20261111;
const DEFAULT_PRECISION_PERCENT = 5;
const CONTROL_TOLERANCE_PERCENT = 1;
const DEFAULT_LATENCY_LIMIT_PERCENT = 10;
const DEFAULT_VALIDATION_BATCHES = 1;
const MAX_VALIDATION_BATCHES = 10;
const MAX_VALIDATION_SEED = 0xffffffff;

function checkValidSeed(seed) {
  return Number.isInteger(seed) && seed >= 0 && seed <= MAX_VALIDATION_SEED;
}

function getValidationSeedBase({ statistics, experimentOptions }) {
  if (statistics?.seed !== undefined) return statistics.seed;
  if (experimentOptions?.seed !== undefined) return experimentOptions.seed;
  return 0;
}

function createValidationBatchPlan({ validationBatches, seedBase }) {
  const plan = [];
  for (let index = 0; index < validationBatches; index += 1) {
    const batch = { batch: index + 1, seed: seedBase + index + 1, order: [] };
    if (index % 2 === 0) batch.order.push('aa', 'control');
    else batch.order.push('control', 'aa');
    plan.push(batch);
  }
  return plan;
}

function getValidationLabel({ phase, validationBatch, validationBatches }) {
  if (!validationBatch || validationBatches === 1) return `calibration-${phase}`;
  return `calibration-validation-${validationBatch.batch}-${phase}`;
}

function checkProfiles(profiles) {
  return (
    Array.isArray(profiles) &&
    profiles.length > 0 &&
    profiles.length <= 3 &&
    profiles.every(
      (profile) =>
        profile &&
        Number.isInteger(profile.warmup) &&
        profile.warmup >= 0 &&
        profile.warmup <= 10000 &&
        Number.isInteger(profile.iterations) &&
        profile.iterations >= 1 &&
        profile.iterations <= 10000 &&
        profile.rounds === 3,
    )
  );
}

function calculatePilotStatus(quality) {
  if (quality.comparison) return quality.status;
  if (quality.warnings.includes('INSUFFICIENT_RUNS') || quality.warnings.includes('INSUFFICIENT_SEGMENT_SAMPLES'))
    return 'insufficient_data';
  const drift = quality.aggregate.earlyLate.changePercent;
  if (drift === null) return 'insufficient_data';
  if (quality.warnings.includes('SHORT_MEASUREMENT') || drift === 'unbounded' || Math.abs(drift) > quality.settings.maximumDriftPercent)
    return 'needs_calibration';
  return 'ready';
}

function getRuns(experiment) {
  return [...experiment.baselineRuns, ...experiment.candidateRuns].filter((run) => run !== null);
}

function getPhaseStatistics({ statistics, seed, pilot, controlPilotRounds, detectableEffectPercent }) {
  return {
    ...statistics,
    confidence: statistics.confidence ?? DEFAULT_CONFIDENCE,
    resamples: statistics.resamples ?? DEFAULT_RESAMPLES,
    seed: seed ?? statistics.seed ?? DEFAULT_SEED,
    minimumRounds: pilot ? controlPilotRounds : (statistics.minimumRounds ?? DEFAULT_MINIMUM_ROUNDS),
    precisionPercent: statistics.precisionPercent ?? DEFAULT_PRECISION_PERCENT,
    equivalencePercent: detectableEffectPercent,
  };
}

function updateCompletedChildEvaluation({ experiment, statistics, verification, quality, evaluation }) {
  experiment.manifest.verification = verification;
  experiment.manifest.statistics = statistics;
  experiment.manifest.measurementQuality = quality;
  experiment.manifest.evaluation = evaluation;
  const manifestPath = resolve(experiment.outputDirectory, 'manifest.json');
  writeFileSync(manifestPath, `${JSON.stringify(experiment.manifest, null, 2)}\n`, { mode: 0o600 });
  writeFileSync(resolve(experiment.outputDirectory, 'evaluation.json'), `${JSON.stringify(evaluation, null, 2)}\n`, { mode: 0o600 });
}

function validateIdentity({ experiment, identity }) {
  for (const run of getRuns(experiment)) {
    const current = {
      source: run.source?.fingerprint,
      mode: run.mode,
      scenarioFingerprint: run.scenarioFingerprint,
      datasetId: run.datasetId,
      environment: run.environment,
    };
    if (
      typeof current.source !== 'string' ||
      current.source.length === 0 ||
      typeof run.runId !== 'string' ||
      typeof run.processInstanceId !== 'string' ||
      identity.runIds.has(run.runId) ||
      identity.processIds.has(run.processInstanceId)
    )
      return false;
    identity.runIds.add(run.runId);
    identity.processIds.add(run.processInstanceId);
    if (identity.current === null) identity.current = current;
    else if (!checkEqualValues(identity.current, current)) return false;
  }
  return true;
}

function checkObservations({ experiment, controlWorkPercent }) {
  const hasControl = controlWorkPercent > 0;
  if (experiment.baselineRuns.length !== experiment.candidateRuns.length || experiment.candidateRuns.length === 0) return false;
  for (let index = 0; index < experiment.candidateRuns.length; index += 1) {
    const baseline = experiment.baselineRuns[index];
    const candidate = experiment.candidateRuns[index];
    if (!baseline || !candidate || baseline.samples.length !== candidate.samples.length) return false;
    if ((baseline.validationControlWorkPercent ?? 0) !== 0 || (candidate.validationControlWorkPercent ?? 0) !== controlWorkPercent)
      return false;
    for (let sampleIndex = 0; sampleIndex < baseline.samples.length; sampleIndex += 1) {
      const left = baseline.samples[sampleIndex];
      const right = candidate.samples[sampleIndex];
      if (!left.success || !right.success || !Number.isSafeInteger(left.sqlCount) || left.sqlCount < 0 || left.sqlCount !== right.sqlCount)
        return false;
      if (
        hasControl &&
        (!checkNonnegative(right.baseElapsedMs) ||
          right.baseElapsedMs === 0 ||
          !checkNonnegative(right.controlElapsedMs) ||
          right.controlElapsedMs === 0 ||
          right.baseElapsedMs + right.controlElapsedMs > right.elapsedMs + 0.000001)
      )
        return false;
    }
  }
  return true;
}

function calculateControlObservation({ experiment, controlWorkPercent, statistics, targetPercent, effectTolerancePercentPoints }) {
  const samples = experiment.candidateRuns.flatMap((run) => run.samples);
  const ratios = samples.map((sample) => (sample.controlElapsedMs / sample.baseElapsedMs) * 100);
  if (ratios.some((ratio) => !Number.isFinite(ratio) || ratio < 0)) return { valid: false, reason: 'CONTROL_TIME_MISSING' };
  const observed = calculateStatistics(ratios);
  const clippedRequests = samples.filter((sample) => (sample.baseElapsedMs * controlWorkPercent) / 100 > 1000).length;
  const tolerancePercentPoints = Math.min(CONTROL_TOLERANCE_PERCENT, controlWorkPercent / 10);
  const lower = controlWorkPercent - tolerancePercentPoints;
  const upper = controlWorkPercent + tolerancePercentPoints;
  const injectedEffect = calculateInjectedLatencyConfidence({ runs: experiment.candidateRuns, ...statistics });
  const targetLower = targetPercent - effectTolerancePercentPoints;
  const targetUpper = targetPercent + effectTolerancePercentPoints;
  const hasTargetInjection =
    injectedEffect.rounds >= (statistics.minimumRounds ?? 10) &&
    injectedEffect.ci.lower >= targetLower &&
    injectedEffect.ci.upper <= targetUpper;
  const baselineP95Ms = calculateStatistics(experiment.baselineRuns.flatMap((run) => run.samples.map((sample) => sample.elapsedMs))).p95;
  const candidateBaseP95Ms = calculateStatistics(samples.map((sample) => sample.baseElapsedMs)).p95;
  return {
    expectedPercent: controlWorkPercent,
    tolerancePercentPoints,
    observed,
    clippedRequests,
    injectedEffect: {
      ...injectedEffect,
      targetPercent,
      targetInterval: { lower: targetLower, upper: targetUpper },
      minimumRounds: statistics.minimumRounds ?? 10,
      status: hasTargetInjection ? 'pass' : 'inconclusive',
    },
    baseLatencyComparison: {
      baselineP95Ms,
      candidateBaseP95Ms,
      changePercent: calculateRegression({ baseline: baselineP95Ms, candidate: candidateBaseP95Ms }),
      scope: 'descriptive baseline-to-candidate-base contrast',
    },
    valid: clippedRequests === 0 && observed.p50 >= lower && observed.p50 <= upper && observed.p95 >= lower && observed.p95 <= upper,
  };
}

function findLatencyCheck(evaluation) {
  return evaluation.checks?.find((entry) => entry.name === 'latencyP95IncreasePercentMax');
}

function checkAa({ evaluation, detectableEffectPercent }) {
  const check = findLatencyCheck(evaluation);
  return (
    check?.precision?.adequate === true &&
    check.equivalence?.status === 'pass' &&
    typeof check.ci?.lower === 'number' &&
    typeof check.ci?.upper === 'number' &&
    check.ci.lower <= 0 &&
    check.ci.upper >= 0 &&
    check.ci.lower >= -detectableEffectPercent &&
    check.ci.upper <= detectableEffectPercent
  );
}

function checkControl(evaluation) {
  const check = findLatencyCheck(evaluation);
  return (
    check?.precision?.adequate === true &&
    check.changeDirection === 'slower' &&
    typeof check.ci?.lower === 'number' &&
    typeof check.ci?.upper === 'number' &&
    check.ci.lower > 0
  );
}

function hasObservationFailures(evaluation) {
  return (
    ['incomparable', 'insufficient_data'].includes(evaluation.status) ||
    (evaluation.status === 'fail' && evaluation.checks.length === 0) ||
    evaluation.checks.some((check) => check.name !== 'latencyP95IncreasePercentMax' && check.status !== 'pass')
  );
}

function getNextControlPercent({ observed, current, target }) {
  if (observed <= -100) return null;
  const next = (((1 + target / 100) / (1 + observed / 100)) * (1 + current / 100) - 1) * 100;
  if (!Number.isFinite(next)) return null;
  const boundedStep = Math.max(current * 0.5, Math.min(current * 1.5, next));
  return Math.round(Math.max(1, Math.min(100, boundedStep)) * 100) / 100;
}

export async function calibrateExperiment({
  experimentOptions,
  profiles,
  qualityOptions = {},
  validationRounds = DEFAULT_VALIDATION_ROUNDS,
  validationBatches = DEFAULT_VALIDATION_BATCHES,
  controlPilotRounds = DEFAULT_CONTROL_PILOT_ROUNDS,
  detectableEffectPercent = DEFAULT_DETECTABLE_EFFECT_PERCENT,
  initialControlWorkPercent = DEFAULT_CONTROL_WORK_PERCENT,
  verification,
  statistics = {},
  executeExperiment = runExperiment,
}) {
  const validationSeedBase = getValidationSeedBase({ statistics, experimentOptions: experimentOptions ?? {} });
  if (
    !experimentOptions ||
    typeof experimentOptions !== 'object' ||
    !statistics ||
    typeof statistics !== 'object' ||
    !checkProfiles(profiles) ||
    !Number.isInteger(validationRounds) ||
    validationRounds < 2 ||
    !Number.isInteger(validationBatches) ||
    validationBatches < 1 ||
    validationBatches > MAX_VALIDATION_BATCHES ||
    (statistics.seed !== undefined && !checkValidSeed(statistics.seed)) ||
    (experimentOptions.seed !== undefined && !checkValidSeed(experimentOptions.seed)) ||
    !checkValidSeed(validationSeedBase) ||
    validationSeedBase > MAX_VALIDATION_SEED - validationBatches ||
    !Number.isInteger(controlPilotRounds) ||
    controlPilotRounds < (statistics?.minimumRounds ?? 10) ||
    controlPilotRounds > validationRounds ||
    !Number.isFinite(detectableEffectPercent) ||
    detectableEffectPercent <= 0 ||
    detectableEffectPercent > 100 ||
    !Number.isFinite(initialControlWorkPercent) ||
    initialControlWorkPercent < 1 ||
    initialControlWorkPercent > 100 ||
    typeof executeExperiment !== 'function'
  )
    throw new TypeError(INVALID_CALIBRATION);
  const measurementTarget = qualityOptions.comparisonTarget ?? experimentOptions.measurementTarget ?? MEASUREMENT_TARGET_STABLE_WINDOW;
  if (experimentOptions.measurementTarget !== undefined && experimentOptions.measurementTarget !== measurementTarget)
    throw new TypeError(INVALID_CALIBRATION);
  const measurementQualityOptions = {
    ...qualityOptions,
    comparisonTarget: measurementTarget,
    confidence: statistics.confidence ?? qualityOptions.confidence,
    resamples: statistics.resamples ?? qualityOptions.resamples,
    seed: statistics.seed ?? qualityOptions.seed,
    minimumRounds: statistics.minimumRounds ?? qualityOptions.minimumRounds,
  };
  calculateExperimentQuality({ ...measurementQualityOptions, baselineRuns: [], candidateRuns: [] });
  const gateVerification = {
    absolute: { errorRateMax: 0 },
    regression: {
      latencyP95IncreasePercentMax: verification?.regression?.latencyP95IncreasePercentMax ?? DEFAULT_LATENCY_LIMIT_PERCENT,
      sqlCountIncreaseMax: 0,
    },
  };
  evaluateExperiment({
    ...statistics,
    candidateRuns: [],
    baselineRuns: [],
    verification: gateVerification,
    equivalencePercent: detectableEffectPercent,
  });
  if (verification)
    evaluateExperiment({ ...statistics, candidateRuns: [], baselineRuns: [], verification, equivalencePercent: detectableEffectPercent });
  if ((statistics.minimumRounds ?? 10) > validationRounds) throw new TypeError(INVALID_CALIBRATION);
  const validationBatchPlan = createValidationBatchPlan({ validationBatches, seedBase: validationSeedBase });
  const outputDirectory = resolve(REPORT_ROOT, `calibration-${randomUUID()}`);
  mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
  const path = resolve(outputDirectory, 'manifest.json');
  const manifest = {
    schemaVersion: 1,
    kind: 'performance-calibration',
    status: 'running',
    selectedProfile: null,
    pilots: [],
    validation: { aa: null, control: null },
    validationBatches: [],
    controlPilots: [],
    selectedControlWorkPercent: null,
    protocol: {
      profiles,
      measurementTarget,
      qualityOptions: measurementQualityOptions,
      validationRounds,
      validationBatches,
      validationBatchPlan,
      verification,
      statistics,
      detectableEffectPercent,
      precisionPercent: statistics.precisionPercent ?? 5,
      initialControlWorkPercent,
      controlPilotRounds,
      maxControlPilots: MAX_CONTROL_PILOTS,
      effectTolerancePercentPoints: Math.min(EFFECT_TOLERANCE_PERCENT, detectableEffectPercent / 5),
      effectToleranceAppliesTo: 'candidate-base-to-total-pilot-and-validation',
      controlValidationCriteria: {
        positiveConfidenceInterval: true,
        targetCoverage: 'diagnostic',
        maximumHalfWidthPercentPoints: statistics.precisionPercent ?? 5,
        injectedEffect: {
          estimand: 'within-candidate base-to-total p95 change',
          targetPercent: detectableEffectPercent,
          marginPercentPoints: Math.min(EFFECT_TOLERANCE_PERCENT, detectableEffectPercent / 5),
          fullConfidenceIntervalWithinTarget: true,
        },
      },
      nextControlFormula:
        'round2(clamp(clamp(((1 + target/100) / (1 + observed/100) * (1 + current/100) - 1) * 100, current * 0.5, current * 1.5), 1, 100))',
      controlTolerancePercentPoints: Math.min(CONTROL_TOLERANCE_PERCENT, initialControlWorkPercent / 10),
      controlToleranceFormula: 'min(1, controlWorkPercent / 10)',
    },
    activePhase: null,
    failures: [],
  };
  const persist = () => writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  const identity = { current: null, runIds: new Set(), processIds: new Set() };
  const root = resolve(experimentOptions.candidateRoot ?? PROJECT_ROOT);
  const recordFailure = (code) => {
    manifest.failures.push({ code });
    manifest.status = 'unresolved';
    manifest.activePhase = null;
    persist();
  };
  const experimentArguments = { ...experimentOptions, measurementTarget, candidateRoot: root, controlDelayMs: 0, errorRateMax: 0 };
  const hasPairedBlocks = Number.isInteger(experimentOptions.blockSize) && experimentOptions.blockSize > 0;
  persist();
  try {
    for (const [index, profile] of profiles.entries()) {
      manifest.activePhase = { name: `pilot-${index + 1}`, profile, startedAt: new Date().toISOString() };
      persist();
      const experiment = await executeExperiment({
        ...experimentArguments,
        ...statistics,
        ...profile,
        baselineRoot: hasPairedBlocks ? root : null,
        controlWorkPercent: 0,
        label: `calibration-pilot-${index + 1}`,
        onStarted: (directory) => {
          manifest.activePhase.resultPath = resolve(directory, 'manifest.json');
          persist();
        },
      });
      const pilot = {
        profile,
        resultPath: resolve(experiment.outputDirectory, 'manifest.json'),
        complete: experiment.manifest.complete,
        quality: null,
        status: 'unresolved',
      };
      manifest.pilots.push(pilot);
      persist();
      if (!experiment.manifest.complete || !validateIdentity({ experiment, identity })) {
        recordFailure('PILOT_EXECUTION_OR_IDENTITY_FAILED');
        return { outputDirectory, manifest };
      }
      pilot.quality = calculateExperimentQuality({
        ...measurementQualityOptions,
        baselineRuns: experiment.baselineRuns,
        candidateRuns: experiment.candidateRuns,
        ...(hasPairedBlocks ? { blockSchedule: experiment.manifest.blockSchedule } : {}),
      });
      const pilotStatistics = getPhaseStatistics({
        statistics,
        pilot: false,
        controlPilotRounds,
        detectableEffectPercent,
      });
      const pilotEvaluation = calculateQualityAdjustedEvaluation({
        evaluation: evaluateExperiment({
          ...pilotStatistics,
          baselineRuns: experiment.baselineRuns.filter((run) => run !== null),
          candidateRuns: experiment.candidateRuns,
          verification: gateVerification,
        }),
        quality: pilot.quality,
      });
      updateCompletedChildEvaluation({
        experiment,
        statistics: pilotStatistics,
        verification: gateVerification,
        quality: pilot.quality,
        evaluation: pilotEvaluation,
      });
      pilot.status = calculatePilotStatus(pilot.quality);
      persist();
      if (pilot.status === 'ready') {
        manifest.selectedProfile = profile;
        persist();
        break;
      }
    }
    if (!manifest.selectedProfile) {
      recordFailure('NO_READY_PROFILE');
      return { outputDirectory, manifest };
    }
    const runPhase = async ({ phase, rounds, controlWorkPercent, pilot = false, validationBatch, seed }) => {
      manifest.activePhase = { name: phase, profile: manifest.selectedProfile, controlWorkPercent, startedAt: new Date().toISOString() };
      persist();
      const experiment = await executeExperiment({
        ...experimentArguments,
        ...statistics,
        ...manifest.selectedProfile,
        rounds,
        baselineRoot: root,
        controlWorkPercent,
        ...(seed === undefined ? {} : { seed }),
        label: getValidationLabel({ phase, validationBatch, validationBatches }),
        onStarted: (directory) => {
          manifest.activePhase.resultPath = resolve(directory, 'manifest.json');
          persist();
        },
      });
      const phaseResult = {
        resultPath: resolve(experiment.outputDirectory, 'manifest.json'),
        complete: experiment.manifest.complete,
        controlWorkPercent,
        evaluation: null,
        budgetEvaluation: null,
        observationValid: false,
        quality: null,
        controlObservation: null,
      };
      if (pilot) manifest.controlPilots.push(phaseResult);
      else if (validationBatch) {
        validationBatch[phase] = phaseResult;
        if (validationBatch.index === 0) manifest.validation[phase] = phaseResult;
      } else manifest.validation[phase] = phaseResult;
      persist();
      if (!experiment.manifest.complete || !validateIdentity({ experiment, identity })) {
        recordFailure(`${phase.toUpperCase()}_EXECUTION_OR_IDENTITY_FAILED`);
        return null;
      }
      phaseResult.observationValid = checkObservations({ experiment, controlWorkPercent });
      const phaseStatistics = getPhaseStatistics({
        statistics,
        seed,
        pilot,
        controlPilotRounds,
        detectableEffectPercent,
      });
      if (controlWorkPercent > 0 && phaseResult.observationValid)
        phaseResult.controlObservation = calculateControlObservation({
          experiment,
          controlWorkPercent,
          statistics: phaseStatistics,
          targetPercent: detectableEffectPercent,
          effectTolerancePercentPoints: manifest.protocol.effectTolerancePercentPoints,
        });
      phaseResult.quality = calculateExperimentQuality({
        ...measurementQualityOptions,
        ...(seed === undefined ? {} : { seed }),
        ...(pilot ? { minimumRounds: controlPilotRounds } : {}),
        baselineRuns: experiment.baselineRuns,
        candidateRuns: experiment.candidateRuns,
        ...(hasPairedBlocks ? { blockSchedule: experiment.manifest.blockSchedule } : {}),
      });
      const args = {
        ...phaseStatistics,
        baselineRuns: experiment.baselineRuns,
        candidateRuns: experiment.candidateRuns,
        verification: gateVerification,
      };
      phaseResult.evaluation = evaluateExperiment(args);
      const childVerification = verification ?? gateVerification;
      let childEvaluation = phaseResult.evaluation;
      if (verification) {
        const budgetEvaluation = evaluateExperiment({ ...args, verification });
        phaseResult.budgetEvaluation = calculateQualityAdjustedEvaluation({ evaluation: budgetEvaluation, quality: phaseResult.quality });
        childEvaluation = phaseResult.budgetEvaluation;
      } else {
        childEvaluation = calculateQualityAdjustedEvaluation({ evaluation: phaseResult.evaluation, quality: phaseResult.quality });
      }
      updateCompletedChildEvaluation({
        experiment,
        statistics: phaseStatistics,
        verification: childVerification,
        quality: phaseResult.quality,
        evaluation: childEvaluation,
      });
      persist();
      return phaseResult;
    };

    let currentControlWorkPercent = initialControlWorkPercent;
    for (let index = 0; index < MAX_CONTROL_PILOTS; index += 1) {
      const pilot = await runPhase({
        phase: `control-pilot-${index + 1}`,
        rounds: controlPilotRounds,
        controlWorkPercent: currentControlWorkPercent,
        pilot: true,
      });
      if (!pilot) return { outputDirectory, manifest };
      if (!pilot.observationValid || !pilot.controlObservation?.valid || hasObservationFailures(pilot.evaluation)) {
        recordFailure('CONTROL_PILOT_OBSERVATION_FAILED');
        return { outputDirectory, manifest };
      }
      if (calculatePilotStatus(pilot.quality) !== 'ready') {
        pilot.status = 'quality_unready';
        recordFailure('CONTROL_PILOT_QUALITY_UNREADY');
        return { outputDirectory, manifest };
      }
      if (findLatencyCheck(pilot.evaluation)?.precision?.adequate !== true) {
        pilot.status = 'imprecise';
        recordFailure('CONTROL_PILOT_IMPRECISE');
        return { outputDirectory, manifest };
      }
      const observed = pilot.controlObservation.injectedEffect.pointEstimate;
      if (typeof observed !== 'number' || !Number.isFinite(observed)) {
        recordFailure('CONTROL_PILOT_EFFECT_UNAVAILABLE');
        return { outputDirectory, manifest };
      }
      pilot.observedEffectPercent = observed;
      pilot.observedNetEffectPercent = findLatencyCheck(pilot.evaluation)?.pointEstimate;
      pilot.selected = Math.abs(observed - detectableEffectPercent) <= manifest.protocol.effectTolerancePercentPoints;
      pilot.status = pilot.selected ? 'selected' : 'adjusting';
      persist();
      if (pilot.selected) {
        manifest.selectedControlWorkPercent = currentControlWorkPercent;
        persist();
        break;
      }
      const next = getNextControlPercent({ observed, current: currentControlWorkPercent, target: detectableEffectPercent });
      pilot.nextControlWorkPercent = next;
      persist();
      if (next === null || next === currentControlWorkPercent) break;
      currentControlWorkPercent = next;
    }
    if (manifest.selectedControlWorkPercent === null) {
      recordFailure('NO_CONTROL_STRENGTH');
      return { outputDirectory, manifest };
    }
    for (let index = 0; index < validationBatchPlan.length; index += 1) {
      const plannedBatch = validationBatchPlan[index];
      const batch = {
        index,
        batch: plannedBatch.batch,
        seed: plannedBatch.seed,
        order: plannedBatch.order,
        aa: null,
        control: null,
        passed: false,
      };
      manifest.validationBatches.push(batch);
      persist();
      for (const phase of batch.order) {
        const result = await runPhase({
          phase,
          rounds: validationRounds,
          controlWorkPercent: phase === 'aa' ? 0 : manifest.selectedControlWorkPercent,
          validationBatch: batch,
          seed: batch.seed,
        });
        if (!result) return { outputDirectory, manifest };
        if (
          !result.observationValid ||
          hasObservationFailures(result.evaluation) ||
          (phase === 'control' && result.controlObservation?.valid !== true)
        ) {
          recordFailure(phase === 'aa' ? 'AA_CORRECTNESS_FAILED' : 'CONTROL_VALIDATION_FAILED');
          return { outputDirectory, manifest };
        }
        if (phase === 'aa') {
          result.passed =
            !hasObservationFailures(result.evaluation) &&
            calculatePilotStatus(result.quality) === 'ready' &&
            checkAa({ evaluation: result.evaluation, detectableEffectPercent });
          if (!result.passed) manifest.failures.push({ code: 'AA_VALIDATION_FAILED', batch: index + 1 });
        } else {
          const check = findLatencyCheck(result.evaluation);
          result.targetCoverage =
            typeof check?.ci?.lower === 'number' && typeof check?.ci?.upper === 'number'
              ? {
                  targetPercent: detectableEffectPercent,
                  containsTarget: check.ci.lower <= detectableEffectPercent && check.ci.upper >= detectableEffectPercent,
                }
              : null;
          result.passed =
            result.controlObservation?.valid === true &&
            result.controlObservation.injectedEffect.status === 'pass' &&
            calculatePilotStatus(result.quality) === 'ready' &&
            checkControl(result.evaluation) &&
            !hasObservationFailures(result.evaluation);
          if (!result.passed) manifest.failures.push({ code: 'CONTROL_VALIDATION_FAILED', batch: index + 1 });
        }
        persist();
      }
      batch.passed = batch.aa.passed && batch.control.passed;
      persist();
    }
    if (!manifest.validationBatches.every((batch) => batch.passed)) {
      manifest.status = 'unresolved';
      manifest.activePhase = null;
      persist();
      return { outputDirectory, manifest };
    }
    manifest.status = 'validated';
    manifest.activePhase = null;
    persist();
  } catch {
    recordFailure('CALIBRATION_EXECUTION_FAILED');
  }
  return { outputDirectory, manifest };
}
