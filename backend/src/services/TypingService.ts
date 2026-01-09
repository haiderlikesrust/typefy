export interface TypingResult {
  wpm: number;
  accuracy: number;
  wordsTyped: number;
  errorsCount: number;
  timeSeconds: number;
}

export interface TypingEvent {
  type: 'keystroke' | 'paste' | 'backspace' | 'delete';
  timestamp: number;
  key?: string;
}

export class TypingService {
  /**
   * Calculate WPM (Words Per Minute)
   * Standard: 5 characters = 1 word
   */
  static calculateWPM(charactersTyped: number, timeSeconds: number): number {
    if (timeSeconds <= 0) return 0;
    const words = charactersTyped / 5;
    const minutes = timeSeconds / 60;
    return Math.round((words / minutes) * 100) / 100; // Round to 2 decimal places
  }

  /**
   * Calculate accuracy percentage
   */
  static calculateAccuracy(totalChars: number, errors: number): number {
    if (totalChars === 0) return 0;
    const correct = totalChars - errors;
    return Math.round((correct / totalChars) * 100 * 100) / 100; // Round to 2 decimal places
  }

  /**
   * Validate typing against original text
   * Returns errors count and statistics
   */
  static validateTyping(originalText: string, typedText: string): {
    errors: number;
    correctChars: number;
    totalChars: number;
    characterStatus: boolean[]; // true = correct, false = incorrect
  } {
    const original = originalText.split('');
    const typed = typedText.split('');
    const characterStatus: boolean[] = [];
    let errors = 0;
    let correctChars = 0;
    const totalChars = Math.min(original.length, typed.length);

    for (let i = 0; i < totalChars; i++) {
      const isCorrect = original[i] === typed[i];
      characterStatus.push(isCorrect);
      if (isCorrect) {
        correctChars++;
      } else {
        errors++;
      }
    }

    // Count extra characters as errors
    if (typed.length > original.length) {
      errors += typed.length - original.length;
      for (let i = original.length; i < typed.length; i++) {
        characterStatus.push(false);
      }
    }

    return {
      errors,
      correctChars,
      totalChars: original.length,
      characterStatus,
    };
  }

  /**
   * Count words typed (standard: 5 characters = 1 word)
   */
  static countWords(charactersTyped: number): number {
    return Math.floor(charactersTyped / 5);
  }

  /**
   * Analyze typing events for suspicious patterns
   * Made much more lenient - only flag obvious bot/automation patterns
   */
  static analyzeTypingPattern(events: TypingEvent[]): {
    hasPasteEvent: boolean;
    averageInterval: number;
    isSuspicious: boolean;
    suspiciousReasons: string[];
  } {
    const suspiciousReasons: string[] = [];
    let hasPasteEvent = false;
    let totalInterval = 0;
    let intervalCount = 0;
    let fastIntervalCount = 0; // Count intervals < 5ms (impossibly fast)

    // Filter out backspace/delete events for interval analysis
    const keystrokeEvents = events.filter(e => e.type === 'keystroke');

    for (let i = 0; i < events.length; i++) {
      const event = events[i];

      // Only flag paste if it actually resulted in significant text addition
      // Since we prevent paste, this should rarely trigger, but check anyway
      if (event.type === 'paste') {
        hasPasteEvent = true;
        // Only flag if there are very few keystrokes compared to text length
        // This indicates paste might have actually worked somehow
        if (keystrokeEvents.length < 3 && events.length < 5) {
          suspiciousReasons.push('Paste event detected with minimal typing');
        }
      }

      if (i > 0 && event.type === 'keystroke') {
        const prevEvent = events[i - 1];
        if (prevEvent.type === 'keystroke') {
          const interval = event.timestamp - prevEvent.timestamp;
          totalInterval += interval;
          intervalCount++;

          // Only flag consistently impossibly fast typing (< 5ms is machine-like)
          // 10ms can happen with key repeat or certain keyboards
          if (interval < 5) {
            fastIntervalCount++;
          }
        }
      }
    }

    const averageInterval = intervalCount > 0 ? totalInterval / intervalCount : 0;

    // Only flag if MANY intervals are impossibly fast (< 5ms) - this is bot-like
    // Require at least 50% of intervals to be < 5ms to flag
    const fastRatio = intervalCount > 0 ? fastIntervalCount / intervalCount : 0;
    if (intervalCount > 20 && fastRatio > 0.5 && averageInterval < 10) {
      suspiciousReasons.push('Consistently impossibly fast keystroke intervals detected (possible automation)');
    }

    // Make consistency check much more lenient
    // Skilled typists DO have consistent rhythms - this is normal!
    // Only flag if intervals are extremely consistent (machine-like) AND very fast
    if (intervalCount > 50) {
      let consistentIntervals = 0;
      for (let i = 1; i < events.length; i++) {
        if (events[i].type === 'keystroke' && events[i - 1].type === 'keystroke') {
          const interval = events[i].timestamp - events[i - 1].timestamp;
          // Increased tolerance to 15ms (was 5ms) - skilled typists can be very consistent
          if (Math.abs(interval - averageInterval) < 15) {
            consistentIntervals++;
          }
        }
      }
      const consistencyRatio = consistentIntervals / intervalCount;
      // Only flag if 95%+ consistent (was 80%) AND average < 30ms (was 50ms)
      // This catches bots, not skilled humans
      if (consistencyRatio > 0.95 && averageInterval < 30) {
        suspiciousReasons.push('Machine-like typing pattern detected (possible automation)');
      }
    }

    // Only flag paste if it actually added significant text (which shouldn't happen since we prevent it)
    const isSuspicious = (hasPasteEvent && suspiciousReasons.length > 0) || (suspiciousReasons.length > 0 && !hasPasteEvent);

    return {
      hasPasteEvent,
      averageInterval,
      isSuspicious,
      suspiciousReasons,
    };
  }

  /**
   * Calculate final typing result
   */
  static calculateResult(
    originalText: string,
    typedText: string,
    startTime: Date,
    endTime: Date,
    events: TypingEvent[]
  ): TypingResult {
    const timeSeconds = (endTime.getTime() - startTime.getTime()) / 1000;
    const validation = this.validateTyping(originalText, typedText);
    const wpm = this.calculateWPM(typedText.length, timeSeconds);
    const accuracy = this.calculateAccuracy(validation.totalChars, validation.errors);
    const wordsTyped = this.countWords(typedText.length);

    return {
      wpm,
      accuracy,
      wordsTyped,
      errorsCount: validation.errors,
      timeSeconds: Math.round(timeSeconds * 100) / 100,
    };
  }
}

