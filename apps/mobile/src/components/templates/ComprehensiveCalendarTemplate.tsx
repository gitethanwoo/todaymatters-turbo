import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import {
  View,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  LayoutChangeEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { ChevronLeft, ChevronRight, HelpCircle, MapPin, MapPinOff } from "lucide-react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  runOnJS,
  cancelAnimation,
  useAnimatedReaction,
} from "react-native-reanimated";
import { FloatingActionButton } from "../atoms/FloatingActionButton";
import { BottomToolbar } from "../organisms/BottomToolbar";
import { Icon } from "../atoms/Icon";
import { useReviewTimeStore, useDemoStore } from "@/stores";
import type {
  CalendarEventMeta,
  EventCategory,
  ScheduledEvent,
} from "@/stores";
import { EventEditorModal } from "../molecules/EventEditorModal";
import { SessionDetailModal } from "../molecules/SessionDetailModal";
import {
  DERIVED_ACTUAL_PREFIX,
  DERIVED_EVIDENCE_PREFIX,
} from "@/lib/calendar/actual-display-events";

// Configuration
const START_HOUR = 0; // 12 AM
const END_HOUR = 23; // Last start hour of the day (11 PM), grid spans to midnight
const HOUR_HEIGHT = 72; // Slightly reduced for better proportions
const TIME_COLUMN_WIDTH = 56;
const GRID_TOP_PADDING = 0;
const GRID_BOTTOM_PADDING = 0; // base bottom padding; we add insets inside component
const BOTTOM_TOOLBAR_HEIGHT = 70;
const TOTAL_HOURS = END_HOUR - START_HOUR + 1;
const GRID_HEIGHT = TOTAL_HOURS * HOUR_HEIGHT;
const GRID_LINE_COLOR = "rgba(148,163,184,0.28)";
const DAY_END_MINUTES = 24 * 60;
const VISIBILITY_DELAY_MINUTES = 10; // buffer before showing Actual events after the line passes

// Theme Colors - Matching Home Page
const COLORS = {
  primary: "#2563EB",
  background: "#F7FAFF", // App background - matches Home
  cardBg: "#FFFFFF",
  textDark: "#111827",
  textMuted: "#64748B",
  textSubtle: "#94A3B8",
  border: "rgba(148,163,184,0.25)",
  borderLight: "rgba(148,163,184,0.12)",
  red: "#EF4444",
};

// Category Styling System - normalized to core value colors
const CATEGORY_STYLES: Record<
  string,
  { bg: string; accent: string; text: string; dashed?: boolean }
> = {
  routine: { bg: "rgba(243, 60, 131, 0.12)", accent: "#F33C83", text: "#F33C83" }, // Faith
  work: { bg: "rgba(31, 165, 110, 0.12)", accent: "#1FA56E", text: "#1FA56E" },
  meal: { bg: "rgba(249, 92, 46, 0.12)", accent: "#F95C2E", text: "#F95C2E" }, // Health
  meeting: { bg: "rgba(31, 165, 110, 0.12)", accent: "#1FA56E", text: "#1FA56E" }, // Work
  health: { bg: "rgba(249, 92, 46, 0.12)", accent: "#F95C2E", text: "#F95C2E" },
  family: { bg: "rgba(245, 158, 11, 0.12)", accent: "#F59E0B", text: "#F59E0B" },
  error: { bg: "#FEF2F2", accent: "#F87171", text: "#DC2626" },
  social: { bg: "rgba(245, 158, 11, 0.12)", accent: "#F59E0B", text: "#F59E0B" }, // Family
  travel: { bg: "#FFFBEB", accent: "#FBBF24", text: "#D97706" },
  finance: { bg: "rgba(16, 185, 129, 0.12)", accent: "#10B981", text: "#10B981" },
  comm: { bg: "rgba(31, 165, 110, 0.12)", accent: "#1FA56E", text: "#1FA56E" }, // Work
  digital: { bg: "rgba(31, 165, 110, 0.12)", accent: "#1FA56E", text: "#1FA56E" }, // Work
  sleep: { bg: "rgba(139, 92, 246, 0.12)", accent: "#8B5CF6", text: "#8B5CF6" }, // Purple
  unknown: { bg: "#FAFAFA", accent: "#CBD5E1", text: "#64748B", dashed: true },
  free: { bg: "rgba(139, 92, 246, 0.12)", accent: "#8B5CF6", text: "#8B5CF6" }, // Personal Growth
  // Intent-based styles for session blocks
  intent_work: { bg: "rgba(31, 165, 110, 0.12)", accent: "#1FA56E", text: "#1FA56E" },
  intent_leisure: { bg: "rgba(139, 92, 246, 0.12)", accent: "#8B5CF6", text: "#8B5CF6" },
  intent_distracted_work: {
    bg: "rgba(31, 165, 110, 0.12)",
    accent: "#1FA56E",
    text: "#1FA56E",
  },
  intent_sleep: { bg: "rgba(139, 92, 246, 0.12)", accent: "#8B5CF6", text: "#8B5CF6" },
  intent_offline: { bg: "#F8FAFC", accent: "#94A3B8", text: "#64748B" },
  intent_mixed: { bg: "#FEF9C3", accent: "#EAB308", text: "#A16207" },
  commute: { bg: "#F8FAFC", accent: "#94A3B8", text: "#64748B" },
};

const CORE_VALUE_DISPLAY: Record<string, string> = {
  faith: "Faith",
  family: "Family",
  health: "Health",
  work: "Work",
  "personal-growth": "Growth",
  finances: "Finance",
};

/** Map app label → emoji for visual scanning in location block subtitles. */
const getAppEmoji = (label: string): string => {
  const l = label.toLowerCase();
  if (/chrome|safari|firefox|brave|browser|edge|opera/.test(l)) return "\u{1F310}"; // 🌐
  if (/gmail|mail|outlook|email/.test(l)) return "\u{2709}\u{FE0F}"; // ✉️
  if (/slack|teams|discord/.test(l)) return "\u{1F4AC}"; // 💬
  if (/settings|preference/.test(l)) return "\u{2699}\u{FE0F}"; // ⚙️
  if (/phone|dialer|call/.test(l)) return "\u{1F4DE}"; // 📞
  if (/message|sms|imessage|whatsapp|telegram|signal/.test(l)) return "\u{1F4AC}"; // 💬
  if (/calendar|gcal/.test(l)) return "\u{1F4C5}"; // 📅
  if (/camera/.test(l)) return "\u{1F4F7}"; // 📷
  if (/map|waze|navigation/.test(l)) return "\u{1F5FA}\u{FE0F}"; // 🗺️
  if (/youtube/.test(l)) return "\u{25B6}\u{FE0F}"; // ▶️
  if (/instagram|tiktok|twitter|facebook|snapchat|reddit|threads/.test(l)) return "\u{1F4F1}"; // 📱
  if (/spotify|music|pandora|soundcloud/.test(l)) return "\u{1F3B5}"; // 🎵
  if (/notes|keep|notion|evernote/.test(l)) return "\u{1F4DD}"; // 📝
  if (/photos|gallery|album/.test(l)) return "\u{1F5BC}\u{FE0F}"; // 🖼️
  if (/files|drive|dropbox/.test(l)) return "\u{1F4C1}"; // 📁
  if (/kindle|books|reading/.test(l)) return "\u{1F4DA}"; // 📚
  if (/fitness|health|strava/.test(l)) return "\u{1F4AA}"; // 💪
  if (/netflix|hulu|disney|video|prime/.test(l)) return "\u{1F3AC}"; // 🎬
  if (/zoom|facetime|meet/.test(l)) return "\u{1F4F9}"; // 📹
  if (/launcher|home/.test(l)) return "\u{1F3E0}"; // 🏠
  if (/clock|alarm|timer/.test(l)) return "\u{23F0}"; // ⏰
  if (/uber|lyft/.test(l)) return "\u{1F697}"; // 🚗
  return "\u{1F4F1}"; // 📱 default
};

// Helper to calculate position
const getCurrentMinutes = () => {
  return new Date().getHours() * 60 + new Date().getMinutes();
};

// Helper to check if a date is today
const isToday = (date: Date): boolean => {
  const today = new Date();
  return (
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  );
};

const formatMinutesLabel = (minutes: number) => {
  "worklet";
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  const suffix = hrs >= 12 ? "p" : "a";
  const hourDisplay = hrs % 12 === 0 ? 12 : hrs % 12;
  return `${hourDisplay}${mins === 0 ? "" : `:${mins.toString().padStart(2, "0")}`}${suffix}`;
};

const getPosition = (startMinutes: number, duration: number) => {
  "worklet";
  const startOffset = startMinutes - START_HOUR * 60;
  const rawTop = (startOffset / 60) * HOUR_HEIGHT;
  const rawHeight = (duration / 60) * HOUR_HEIGHT;

  const clampedTop = Math.max(rawTop, 0);
  const clampedBottom = Math.min(rawTop + rawHeight, GRID_HEIGHT);
  const height = Math.max(clampedBottom - clampedTop, 12);

  return { top: clampedTop, height };
};

// Event type for the calendar (matches store structure)
type CalendarEvent = {
  id: string;
  title: string;
  description: string;
  startMinutes: number;
  duration: number;
  category: string;
  isBig3?: boolean;
  meta?: CalendarEventMeta;
};

interface TimeEventBlockProps {
  event: CalendarEvent;
  visibleUntilMinutes?: number;
  onPress?: (event: CalendarEvent) => void;
  enableReviewTimeShortcut?: boolean;
}

/**
 * Get the style key for a session block based on its intent.
 * Falls back to the event category if not a session block.
 */
const getSessionBlockStyleKey = (event: CalendarEvent): string => {
  const meta = event.meta;
  if (meta?.kind === "session_block") {
    const intent = meta.intent;
    // Map intents to style keys
    if (intent === "work") return "intent_work";
    if (intent === "leisure") return "intent_leisure";
    if (intent === "distracted_work") return "intent_distracted_work";
    if (intent === "sleep") return "intent_sleep";
    if (intent === "offline") return "intent_offline";
    if (intent === "mixed") return "intent_mixed";
  }
  // Check for commute events
  if (meta?.kind === "commute" || meta?.intent === "commute") {
    return "commute";
  }
  // BRAVO/CHARLIE location blocks — check for value_label first
  if (meta?.kind === "location_block" || meta?.kind === "travel") {
    // If there's a value_label, map it to the appropriate category style
    if (meta.value_label) {
      const valueLabel = meta.value_label.toLowerCase();
      if (valueLabel === "faith") return "routine";
      if (valueLabel === "family") return "family";
      if (valueLabel === "health") return "health";
      if (valueLabel === "work") return "work";
      if (valueLabel === "personal-growth") return "free";
      if (valueLabel === "finances") return "finance";
    }
    // Fall back to the event's category (locationCategoryToEventCategory)
    return event.category;
  }
  return event.category;
};

/**
 * Build a subtitle string from session block summary (top 3 apps).
 */
const buildSessionBlockSubtitle = (event: CalendarEvent): string | null => {
  const meta = event.meta;
  if (meta?.kind !== "session_block") return null;

  const summary = meta.summary;
  if (!summary || summary.length === 0) return null;

  // Format top apps with duration
  return summary
    .slice(0, 3)
    .map((item) => {
      const mins = Math.round(item.seconds / 60);
      return mins >= 60
        ? `${item.label} ${Math.floor(mins / 60)}h${mins % 60 > 0 ? `${mins % 60}m` : ""}`
        : `${item.label} ${mins}m`;
    })
    .join(" · ");
};

/**
 * Build a subtitle for BRAVO/CHARLIE location-block events.
 * Shows top apps if available, otherwise the activity inference description.
 */
const buildLocationBlockSubtitle = (event: CalendarEvent): string | null => {
  const meta = event.meta;
  const kind = meta?.kind;
  // Only handle location blocks and travel blocks from the new pipeline
  if (kind !== "location_block" && kind !== "travel") return null;

  // Show top apps with emoji prefixes if available
  const summary = meta?.summary;
  if (summary && summary.length > 0) {
    return summary
      .slice(0, 3)
      .map((item) => {
        const emoji = getAppEmoji(item.label);
        const mins = Math.round(item.seconds / 60);
        const dur = mins >= 60
          ? `${Math.floor(mins / 60)}h${mins % 60 > 0 ? `${mins % 60}m` : ""}`
          : `${mins}m`;
        return `${emoji} ${dur}`;
      })
      .join("  ");
  }

  // Fall back to the event description (activity inference)
  if (event.description) return event.description;

  return null;
};

const TimeEventBlock = ({
  event,
  visibleUntilMinutes,
  onPress,
  enableReviewTimeShortcut = true,
}: TimeEventBlockProps) => {
  const router = useRouter();
  const setHighlightedBlockId = useReviewTimeStore(
    (state) => state.setHighlightedBlockId,
  );
  const eventStart = event.startMinutes;
  const eventEnd = event.startMinutes + event.duration;
  const effectiveVisibleEnd = visibleUntilMinutes
    ? Math.min(eventEnd, visibleUntilMinutes)
    : eventEnd;
  const visibleDuration = Math.max(effectiveVisibleEnd - eventStart, 0);
  const shouldRender = visibleDuration > 0;
  const { top, height } = getPosition(eventStart, visibleDuration || 1);

  // Determine if this is a session block or location block and get appropriate styles
  const isSessionBlock = event.meta?.kind === "session_block";
  const isLocationBlock =
    event.meta?.kind === "location_block" || event.meta?.kind === "travel";
  const styleKey = getSessionBlockStyleKey(event);
  const catStyles = CATEGORY_STYLES[styleKey] || CATEGORY_STYLES.work;

  const isUnknown =
    event.category === "unknown" || event.meta?.kind === "unknown_gap";
  const extendsAbove = eventStart <= START_HOUR * 60;
  const extendsBelow = eventEnd >= DAY_END_MINUTES;
  const hasHiddenTail = !!visibleUntilMinutes && visibleUntilMinutes < eventEnd;

  // Get session block subtitle (top apps)
  const sessionSubtitle = buildSessionBlockSubtitle(event);
  // Get location block subtitle (top apps / inference)
  const locationSubtitle = buildLocationBlockSubtitle(event);
  const hasPlaceLabel =
    (isSessionBlock || isLocationBlock) && event.meta?.place_label;
  const isFuzzyLocation =
    (isSessionBlock || isLocationBlock) &&
    event.meta?.fuzzy_location === true;

  if (!shouldRender) {
    return null;
  }

  const isSmall = event.duration < 30;
  const isTiny = event.duration < 20;
  const blockHeight = Math.max(height - 2, 16);
  const maxTitleLines = blockHeight >= 48 ? 2 : 1;
  const maxDescriptionLines = !isSmall
    ? blockHeight >= 96
      ? 4
      : blockHeight >= 72
        ? 3
        : blockHeight >= 48
          ? 2
          : blockHeight >= 32
            ? 1
            : 0
    : 0;

  // Location block tier sizing (only for location blocks)
  const showLocationBadge = isLocationBlock && event.duration >= 20;
  const showLocationSubtitle = isLocationBlock && event.duration >= 30;

  // Computed display values for location blocks
  const valueLabelDisplay = isLocationBlock && event.meta?.value_label
    ? CORE_VALUE_DISPLAY[event.meta.value_label.toLowerCase()] ?? null
    : null;

  const handlePress = () => {
    // unknown_gap events always open actual-adjust for full editing
    if (event.meta?.kind === "unknown_gap") {
      router.push({
        pathname: "/actual-adjust",
        params: {
          id: event.id,
          title: event.title,
          description: event.description,
          category: event.category,
          startMinutes: String(event.startMinutes),
          duration: String(event.duration),
          meta: event.meta ? JSON.stringify(event.meta) : undefined,
        },
      });
      return;
    }

    if (isUnknown && enableReviewTimeShortcut) {
      // Set which block to highlight before navigating
      setHighlightedBlockId(event.id);
      router.push({
        pathname: "/review-time",
        params: {
          focusId: event.id,
          startMinutes: String(event.startMinutes),
          duration: String(event.duration),
          title: event.title,
          description: event.description,
        },
      });
      return;
    }

    onPress?.(event);
  };

  // Fuzzy locations get dashed border to indicate approximate location
  const useDashedBorder = isUnknown || isFuzzyLocation;

  return (
    <TouchableOpacity
      onPress={handlePress}
      activeOpacity={0.75}
      style={[
        styles.eventBlock,
        {
          top,
          height: blockHeight,
          backgroundColor: catStyles.bg,
          borderLeftColor: catStyles.accent,
          borderStyle: useDashedBorder ? "dashed" : "solid",
          borderColor: useDashedBorder ? catStyles.accent : "transparent",
          borderWidth: useDashedBorder ? 1 : 0,
          borderLeftWidth: 3,
          paddingVertical: isTiny ? 1 : 4,
          justifyContent: isTiny ? "center" : "flex-start",
          borderTopLeftRadius: extendsAbove ? 0 : 6,
          borderTopRightRadius: extendsAbove ? 0 : 6,
          borderBottomLeftRadius: extendsBelow || hasHiddenTail ? 0 : 6,
          borderBottomRightRadius: extendsBelow || hasHiddenTail ? 0 : 6,
          // Subtle shadow for depth
          shadowColor: "#000",
          shadowOffset: { width: 0, height: 1 },
          shadowOpacity: 0.04,
          shadowRadius: 2,
          elevation: 1,
        },
      ]}
    >
      <View style={styles.eventContent}>
        {/* Location icon for session/location blocks with place label */}
        {/* Use MapPinOff for fuzzy locations to indicate approximate location */}
        {(isSessionBlock || isLocationBlock) && hasPlaceLabel && !isTiny && (
          <Icon
            icon={isFuzzyLocation ? MapPinOff : MapPin}
            size={10}
            color={catStyles.text}
            style={{ marginRight: 3, opacity: isFuzzyLocation ? 0.5 : 0.7 }}
          />
        )}
        {isUnknown && !isTiny && (
          <Icon
            icon={HelpCircle}
            size={10}
            color={catStyles.text}
            style={{ marginRight: 3, opacity: 0.7 }}
          />
        )}
        <Text
          numberOfLines={maxTitleLines}
          style={[
            styles.eventTitle,
            {
              color: catStyles.text,
              fontSize: isTiny ? 9 : 11,
              lineHeight: isTiny ? 11 : 14,
            },
          ]}
        >
          {event.title}
        </Text>
      </View>
      {/* Session block subtitle: top 3 apps with duration */}
      {isSessionBlock && sessionSubtitle && maxDescriptionLines > 0 && (
        <Text
          numberOfLines={Math.min(maxDescriptionLines, 2)}
          style={[styles.eventDescription, { color: catStyles.text, opacity: 0.8 }]}
        >
          {sessionSubtitle}
        </Text>
      )}
      {/* Location block: Core Value badge (20min+) */}
      {showLocationBadge && valueLabelDisplay && (
        <View style={[locStyles.valueBadge, { backgroundColor: catStyles.accent }]}>
          <Text style={locStyles.valueBadgeText}>{valueLabelDisplay}</Text>
        </View>
      )}
      {/* Location block: emoji app subtitle (30min+) */}
      {showLocationSubtitle && locationSubtitle && (
        <Text
          numberOfLines={maxDescriptionLines >= 2 ? 2 : 1}
          style={[locStyles.appSubtitle, { color: catStyles.text }]}
        >
          {locationSubtitle}
        </Text>
      )}
      {/* Regular event description (non-session & non-location blocks) */}
      {!isSessionBlock && !isLocationBlock && maxDescriptionLines > 0 && event.description && (
        <Text
          numberOfLines={maxDescriptionLines}
          style={[styles.eventDescription, { color: catStyles.text }]}
        >
          {event.description}
        </Text>
      )}
    </TouchableOpacity>
  );
};

interface ComprehensiveCalendarTemplateProps {
  selectedDate: Date;
  plannedEvents: ScheduledEvent[];
  actualEvents: ScheduledEvent[];
  /** When true, shows a subtle loading indicator in the Actual column */
  actualEventsLoading?: boolean;
  onPrevDay: () => void;
  onNextDay: () => void;
  onAddEvent: (column?: "planned" | "actual", startMinutes?: number) => void;
  onUpdatePlannedEvent: (
    eventId: string,
    updates: {
      title?: string;
      location?: string;
      category?: EventCategory;
      isBig3?: boolean;
      startMinutes?: number;
      duration?: number;
      valueLabel?: string | null;
      valueSubcategory?: string | null;
    },
  ) => void | Promise<void>;
  onDeletePlannedEvent: (eventId: string) => void | Promise<void>;
  onUpdateActualEvent: (
    eventId: string,
    updates: {
      title?: string;
      location?: string;
      category?: EventCategory;
      isBig3?: boolean;
      startMinutes?: number;
      duration?: number;
      valueLabel?: string | null;
      valueSubcategory?: string | null;
    },
  ) => void | Promise<void>;
  onDeleteActualEvent: (eventId: string) => void | Promise<void>;
  /** Callback when a new place is added from a session detail modal */
  onAddPlace?: (placeLabel: string) => void | Promise<void>;
}

export const ComprehensiveCalendarTemplate = ({
  selectedDate,
  plannedEvents,
  actualEvents,
  actualEventsLoading = false,
  onPrevDay,
  onNextDay,
  onAddEvent,
  onUpdatePlannedEvent,
  onDeletePlannedEvent,
  onUpdateActualEvent,
  onAddPlace,
  onDeleteActualEvent,
}: ComprehensiveCalendarTemplateProps) => {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const scrollViewRef = useRef<ScrollView | null>(null);
  const [scrollViewHeight, setScrollViewHeight] = useState(0);
  const [hasAutoCentered, setHasAutoCentered] = useState(false);
  const bottomPadding =
    GRID_BOTTOM_PADDING + insets.bottom + BOTTOM_TOOLBAR_HEIGHT; // keep grid clear of toolbar
  const contentHeight = GRID_HEIGHT + GRID_TOP_PADDING + bottomPadding;
  const [realMinutes, setRealMinutes] = useState(getCurrentMinutes());
  const [editorEvent, setEditorEvent] = useState<ScheduledEvent | null>(null);
  const [editorColumn, setEditorColumn] = useState<"planned" | "actual">(
    "planned",
  );
  const [isEditorVisible, setIsEditorVisible] = useState(false);
  const [isScrollEnabled, setIsScrollEnabled] = useState(true);

  // Session detail modal state
  const [sessionDetailEvent, setSessionDetailEvent] = useState<ScheduledEvent | null>(null);
  const [isSessionDetailVisible, setIsSessionDetailVisible] = useState(false);

  // Demo mode support - use simulated time when active
  const isDemoActive = useDemoStore((state) => state.isActive);
  const simulatedHour = useDemoStore((state) => state.simulatedHour);
  const simulatedMinute = useDemoStore((state) => state.simulatedMinute);

  // Use simulated time in demo mode, real time otherwise
  const currentMinutes = isDemoActive
    ? simulatedHour * 60 + simulatedMinute
    : realMinutes;

  // Split all-day events (holidays, multi-day events) from timeline events
  const allDayPlannedEvents = useMemo(
    () => plannedEvents.filter((e) => e.isAllDay),
    [plannedEvents],
  );
  const timelinePlannedEvents = useMemo(
    () => plannedEvents.filter((e) => !e.isAllDay),
    [plannedEvents],
  );
  const allDayActualEvents = useMemo(
    () => actualEvents.filter((e) => e.isAllDay),
    [actualEvents],
  );
  const timelineActualEvents = useMemo(
    () => actualEvents.filter((e) => !e.isAllDay),
    [actualEvents],
  );
  const allDayEvents = useMemo(
    () => [...allDayPlannedEvents, ...allDayActualEvents],
    [allDayPlannedEvents, allDayActualEvents],
  );

  // Shared values for dragging new event
  const isDraggingNew = useSharedValue(false);
  const dragMinutes = useSharedValue(0);
  const dragColumnIndex = useSharedValue(0); // 0 = planned, 1 = actual
  const gridLayoutWidth = useSharedValue(0);

  const [dragTimeLabel, setDragTimeLabel] = useState("");

  const handleAddEvent = useCallback(
    (column?: "planned" | "actual", minutes?: number) => {
      onAddEvent(column, minutes);
    },
    [onAddEvent],
  );

  const updateDragLabel = useCallback((minutes: number) => {
    setDragTimeLabel(formatMinutesLabel(minutes));
  }, []);

  useAnimatedReaction(
    () => ({
      minutes: dragMinutes.value,
      isDragging: isDraggingNew.value,
    }),
    (data) => {
      if (data.isDragging) {
        runOnJS(updateDragLabel)(data.minutes);
      }
    },
  );

  const dragGesture = Gesture.Pan()
    .activateAfterLongPress(400)
    .onStart((e) => {
      "worklet";
      isDraggingNew.value = true;
      runOnJS(setIsScrollEnabled)(false);

      const columnWidth = gridLayoutWidth.value / 2;
      if (columnWidth > 0) {
        dragColumnIndex.value = e.x > columnWidth ? 1 : 0;
      }

      const minutes = (e.y / HOUR_HEIGHT) * 60;
      dragMinutes.value = Math.round(minutes / 15) * 15;
    })
    .onUpdate((e) => {
      "worklet";
      const y = e.y;
      const minutes = (y / HOUR_HEIGHT) * 60;
      dragMinutes.value = Math.round(minutes / 15) * 15;

      const columnWidth = gridLayoutWidth.value / 2;
      if (columnWidth > 0) {
        dragColumnIndex.value = e.x > columnWidth ? 1 : 0;
      }
    })
    .onEnd(() => {
      "worklet";
      const finalMinutes = dragMinutes.value;
      const finalColumn = dragColumnIndex.value === 1 ? "actual" : "planned";
      runOnJS(handleAddEvent)(finalColumn, finalMinutes);
    })
    .onFinalize(() => {
      "worklet";
      isDraggingNew.value = false;
      runOnJS(setIsScrollEnabled)(true);
    });

  const shadowBlockStyle = useAnimatedStyle(() => {
    if (!isDraggingNew.value) return { display: "none" };

    const { top, height } = getPosition(dragMinutes.value, 15);
    const columnWidth = gridLayoutWidth.value / 2;
    const left = dragColumnIndex.value === 0 ? 0 : columnWidth;

    return {
      display: "flex",
      position: "absolute",
      top,
      height,
      left: left + 3,
      width: columnWidth - 6,
      backgroundColor: "rgba(37, 99, 235, 0.15)",
      borderLeftWidth: 3,
      borderLeftColor: COLORS.primary,
      borderRadius: 6,
      zIndex: 100,
    };
  });

  const hours = [];
  for (let i = START_HOUR; i <= END_HOUR; i++) {
    hours.push(i);
  }

  useEffect(() => {
    // Only update real time when not in demo mode
    if (isDemoActive) return;

    const interval = setInterval(() => {
      setRealMinutes(getCurrentMinutes());
    }, 30000);

    return () => clearInterval(interval);
  }, [isDemoActive]);

  // Calculate current time indicator position
  const currentIndicatorTop = getPosition(currentMinutes, 0).top;
  const isSelectedDateToday = isToday(selectedDate);
  const shouldShowCurrentIndicator =
    isSelectedDateToday &&
    currentMinutes >= START_HOUR * 60 &&
    currentMinutes <= END_HOUR * 60;
  const clampedIndicatorTop = Math.min(
    Math.max(currentIndicatorTop, 0),
    GRID_HEIGHT,
  );
  const currentIndicatorOffset = GRID_TOP_PADDING + clampedIndicatorTop;
  const shouldLimitActualToNow = true;
  const visibilityCutoff = currentMinutes - VISIBILITY_DELAY_MINUTES;
  const actualVisibleUntil =
    shouldLimitActualToNow && isSelectedDateToday
      ? visibilityCutoff
      : undefined;

  const handleOpenEditor = (
    event: CalendarEvent,
    column: "planned" | "actual",
  ) => {
    if (column === "actual") {
      return;
    }
    if (
      (event.id.startsWith(DERIVED_ACTUAL_PREFIX) ||
        event.id.startsWith(DERIVED_EVIDENCE_PREFIX)) &&
      event.category !== "unknown" &&
      event.meta?.kind !== "unknown_gap"
    ) {
      return;
    }
    const fullEvent =
      column === "planned"
        ? plannedEvents.find((e) => e.id === event.id)
        : actualEvents.find((e) => e.id === event.id);
    if (!fullEvent) return;
    setEditorEvent(fullEvent);
    setEditorColumn(column);
    setIsEditorVisible(true);
  };

  const handleCloseEditor = () => {
    setIsEditorVisible(false);
    setEditorEvent(null);
  };

  useEffect(() => {
    if (!shouldShowCurrentIndicator || !scrollViewHeight || hasAutoCentered) {
      return;
    }

    const maxScroll = Math.max(contentHeight - scrollViewHeight, 0);
    const desiredOffset = currentIndicatorOffset - scrollViewHeight / 2;
    const clampedOffset = Math.min(Math.max(desiredOffset, 0), maxScroll);

    scrollViewRef.current?.scrollTo({ y: clampedOffset, animated: false });
    setHasAutoCentered(true);
  }, [
    contentHeight,
    currentIndicatorOffset,
    hasAutoCentered,
    scrollViewHeight,
    shouldShowCurrentIndicator,
  ]);

  const dayName = useMemo(() => {
    return (
      new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(
        selectedDate,
      ) + ","
    );
  }, [selectedDate]);

  const dateStr = useMemo(() => {
    return new Intl.DateTimeFormat("en-US", {
      month: "long",
      day: "numeric",
    }).format(selectedDate);
  }, [selectedDate]);

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      {/* Premium Header - Matching Home Style */}
      <View style={styles.header}>
        <View style={styles.headerContent}>
          <View style={styles.dateSection}>
            <Text style={styles.dayText}>{dayName}</Text>
            <Text style={styles.dateText}>{dateStr}</Text>
          </View>
          <View style={styles.navButtons}>
            <TouchableOpacity
              style={styles.navButton}
              activeOpacity={0.7}
              onPress={onPrevDay}
            >
              <Icon icon={ChevronLeft} size={22} color={COLORS.textMuted} />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.navButton}
              activeOpacity={0.7}
              onPress={onNextDay}
            >
              <Icon icon={ChevronRight} size={22} color={COLORS.textMuted} />
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {/* Calendar Card Container */}
      <View style={styles.calendarCard}>
        {/* Column Headers */}
        <View style={styles.columnHeaders}>
          <View style={{ width: TIME_COLUMN_WIDTH }} />
          <View style={styles.headerLabelContainer}>
            <Text style={styles.headerLabel}>PLANNED</Text>
          </View>
          <View style={styles.headerDivider} />
          <View style={styles.headerLabelContainer}>
            <Text style={styles.headerLabel}>ACTUAL</Text>
          </View>
        </View>

        {/* All-Day Event Banners */}
        {allDayEvents.length > 0 && (
          <View style={styles.allDayContainer}>
            {allDayEvents.map((event) => {
              const style = CATEGORY_STYLES[event.category] ?? CATEGORY_STYLES.unknown;
              return (
                <View
                  key={event.id}
                  style={[
                    styles.allDayBanner,
                    { backgroundColor: style.bg, borderLeftColor: style.accent },
                  ]}
                >
                  <Text
                    style={[styles.allDayText, { color: style.text }]}
                    numberOfLines={1}
                  >
                    {event.title}
                  </Text>
                </View>
              );
            })}
          </View>
        )}

        <ScrollView
          ref={scrollViewRef}
          scrollEnabled={isScrollEnabled}
          style={styles.scrollView}
          contentContainerStyle={{
            height: contentHeight,
            paddingTop: GRID_TOP_PADDING,
            paddingBottom: bottomPadding,
          }}
          bounces={false}
          alwaysBounceVertical={false}
          overScrollMode="never"
          onLayout={(event) =>
            setScrollViewHeight(event.nativeEvent.layout.height)
          }
          showsVerticalScrollIndicator={false}
        >
          <View style={[styles.gridRow, { height: GRID_HEIGHT }]}>
            {/* Time Column */}
            <View style={styles.timeColumn}>
              {hours.map((hour) => {
                const isCurrentHour = Math.floor(currentMinutes / 60) === hour;
                return (
                  <View key={hour} style={styles.timeSlot}>
                    {!isCurrentHour && (
                      <Text style={styles.timeLabel}>
                        {hour === 0
                          ? "12a"
                          : hour === 12
                            ? "12p"
                            : hour > 12
                              ? `${hour - 12}p`
                              : `${hour}a`}
                      </Text>
                    )}
                  </View>
                );
              })}
            </View>

            {/* Grid Container */}
            <View
              style={styles.gridContainer}
              onLayout={(e) => {
                gridLayoutWidth.value = e.nativeEvent.layout.width;
              }}
            >
              {/* Base grid for spacing */}
              {hours.map((hour) => (
                <View key={`grid-${hour}`} style={styles.gridLine} />
              ))}

              {/* Events Layer */}
              <GestureDetector gesture={dragGesture}>
                <View style={styles.eventsContainer}>
                  <View style={styles.column}>
                    {timelinePlannedEvents.map((event) => (
                      <TimeEventBlock
                        key={event.id}
                        event={event}
                        onPress={(evt) => handleOpenEditor(evt, "planned")}
                      />
                    ))}
                  </View>
                  <View style={styles.columnDivider} />
                  <View style={styles.column}>
                    {actualEventsLoading && timelineActualEvents.length === 0 ? (
                      /* Skeleton shimmer while BRAVO/CHARLIE data loads */
                      <>
                        {[
                          { top: 6 * HOUR_HEIGHT, h: 2.5 * HOUR_HEIGHT },
                          { top: 9 * HOUR_HEIGHT, h: 1.5 * HOUR_HEIGHT },
                          { top: 11 * HOUR_HEIGHT, h: 3 * HOUR_HEIGHT },
                          { top: 15 * HOUR_HEIGHT, h: 2 * HOUR_HEIGHT },
                        ].map((s, i) => (
                          <View
                            key={`skel-${i}`}
                            style={{
                              position: "absolute",
                              top: s.top,
                              height: s.h,
                              left: 3,
                              right: 3,
                              backgroundColor: "rgba(148,163,184,0.08)",
                              borderRadius: 6,
                              borderLeftWidth: 3,
                              borderLeftColor: "rgba(148,163,184,0.2)",
                            }}
                          />
                        ))}
                      </>
                    ) : (
                      timelineActualEvents.map((event) => (
                        <TimeEventBlock
                          key={event.id}
                          event={event}
                          visibleUntilMinutes={actualVisibleUntil}
                          enableReviewTimeShortcut={false}
                          onPress={() => {
                            // Default: navigate to actual-adjust
                            router.push({
                              pathname: "/actual-adjust",
                              params: {
                                id: event.id,
                                title: event.title,
                                description: event.description,
                                category: event.category,
                                startMinutes: String(event.startMinutes),
                                duration: String(event.duration),
                                meta: event.meta
                                  ? JSON.stringify(event.meta)
                                  : undefined,
                              },
                            });
                          }}
                        />
                      ))
                    )}
                  </View>

                  {/* Shadow block for dragging new event */}
                  <Animated.View style={shadowBlockStyle}>
                    <View style={{ padding: 4, flex: 1 }}>
                      <Text
                        style={{
                          fontSize: 10,
                          fontWeight: "800",
                          color: COLORS.primary,
                        }}
                      >
                        New Event
                      </Text>
                      <Text
                        style={{
                          fontSize: 9,
                          fontWeight: "600",
                          color: COLORS.primary,
                          opacity: 0.8,
                        }}
                      >
                        {dragTimeLabel}
                      </Text>
                    </View>
                  </Animated.View>
                </View>
              </GestureDetector>

              {/* Overlay grid lines so they sit above events */}
              <View pointerEvents="none" style={styles.gridLinesOverlay}>
                {hours.map((hour) => (
                  <View
                    key={`grid-overlay-${hour}`}
                    style={styles.gridLineOverlay}
                  />
                ))}
              </View>
            </View>

            {/* Current Time Indicator */}
            {shouldShowCurrentIndicator && (
              <View
                style={[
                  styles.currentTimeIndicator,
                  { top: clampedIndicatorTop },
                ]}
              >
                <View style={styles.currentTimeLabelContainer}>
                  <Text style={styles.currentTimeLabel}>
                    {formatMinutesLabel(currentMinutes).replace(/[ap]$/, "")}
                  </Text>
                </View>
                <View style={styles.currentTimeLine} />
              </View>
            )}
          </View>
        </ScrollView>
      </View>

      <EventEditorModal
        event={editorEvent}
        visible={isEditorVisible}
        onClose={handleCloseEditor}
        onSave={(updates) => {
          if (!editorEvent) return;
          if (editorColumn === "planned") {
            void onUpdatePlannedEvent(editorEvent.id, updates);
          } else {
            void onUpdateActualEvent(editorEvent.id, updates);
          }
          handleCloseEditor();
        }}
        onDelete={() => {
          if (!editorEvent) return;
          if (editorColumn === "planned") {
            void onDeletePlannedEvent(editorEvent.id);
          } else {
            void onDeleteActualEvent(editorEvent.id);
          }
          handleCloseEditor();
        }}
      />

      <SessionDetailModal
        event={sessionDetailEvent}
        visible={isSessionDetailVisible}
        onClose={() => {
          setIsSessionDetailVisible(false);
          setSessionDetailEvent(null);
        }}
        dayStart={selectedDate}
        allActualEvents={actualEvents}
        onSplit={(firstEvent, secondEvent) => {
          // Refresh the actual events after split
          // The parent component should refetch events
          setIsSessionDetailVisible(false);
          setSessionDetailEvent(null);
        }}
        onMerge={(mergedEvent) => {
          // Refresh the actual events after merge
          // The parent component should refetch events
          setIsSessionDetailVisible(false);
          setSessionDetailEvent(null);
        }}
        onAddPlace={(placeLabel) => {
          // Refresh the actual events after adding a place
          // The parent component should refetch events to pick up new place labels
          if (onAddPlace) {
            onAddPlace(placeLabel);
          }
          setIsSessionDetailVisible(false);
          setSessionDetailEvent(null);
        }}
      />

      <FloatingActionButton
        bottomOffset={insets.bottom + 82}
        onPress={handleAddEvent}
      />
      <BottomToolbar />
    </View>
  );
};

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  header: {
    paddingHorizontal: 24,
    paddingTop: 16,
    paddingBottom: 20,
  },
  headerContent: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  dateSection: {
    flex: 1,
  },
  dayText: {
    fontSize: 32,
    fontWeight: "800",
    color: COLORS.textDark,
    letterSpacing: -0.5,
  },
  dateText: {
    fontSize: 32,
    fontWeight: "800",
    color: COLORS.primary,
    letterSpacing: -0.5,
    marginTop: -4,
  },
  navButtons: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 8,
  },
  navButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "rgba(148,163,184,0.08)",
    alignItems: "center",
    justifyContent: "center",
  },
  calendarCard: {
    flex: 1,
    backgroundColor: COLORS.cardBg,
    marginHorizontal: 12,
    marginBottom: 12,
    borderRadius: 16,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
  },
  allDayContainer: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    gap: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "rgba(148,163,184,0.25)",
    backgroundColor: "rgba(248,250,252,0.8)",
  },
  allDayBanner: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderLeftWidth: 3,
  },
  allDayText: {
    fontSize: 13,
    fontWeight: "600",
    flex: 1,
  },
  columnHeaders: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.border,
    backgroundColor: COLORS.cardBg,
  },
  headerLabelContainer: {
    flex: 1,
    alignItems: "center",
  },
  headerLabel: {
    fontSize: 11,
    fontWeight: "800",
    color: COLORS.textMuted,
    letterSpacing: 0.8,
  },
  headerDivider: {
    width: 1,
    height: 16,
    backgroundColor: COLORS.border,
  },
  scrollView: {
    flex: 1,
  },
  gridRow: {
    flexDirection: "row",
    flex: 1,
    position: "relative",
  },
  timeColumn: {
    width: TIME_COLUMN_WIDTH,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: COLORS.borderLight,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: GRID_LINE_COLOR,
  },
  timeSlot: {
    height: HOUR_HEIGHT,
    justifyContent: "flex-start",
    paddingTop: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: GRID_LINE_COLOR,
  },
  timeLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: COLORS.textSubtle,
    textAlign: "right",
    paddingRight: 10,
    marginTop: -2,
  },
  gridContainer: {
    flex: 1,
    position: "relative",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: GRID_LINE_COLOR,
  },
  gridLine: {
    height: HOUR_HEIGHT,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: GRID_LINE_COLOR,
  },
  gridLinesOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: "flex-start",
  },
  gridLineOverlay: {
    height: HOUR_HEIGHT,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: GRID_LINE_COLOR,
  },
  eventsContainer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
  },
  column: {
    flex: 1,
    position: "relative",
    paddingHorizontal: 3,
  },
  columnDivider: {
    width: StyleSheet.hairlineWidth,
    backgroundColor: COLORS.border,
  },
  eventBlock: {
    position: "absolute",
    left: 2,
    right: 2,
    borderRadius: 6,
    paddingHorizontal: 6,
    overflow: "hidden",
  },
  eventContent: {
    flexDirection: "row",
    alignItems: "flex-start",
  },
  eventTitle: {
    fontWeight: "700",
    letterSpacing: -0.2,
    flex: 1,
    flexShrink: 1,
  },
  eventDescription: {
    fontSize: 10,
    fontWeight: "500",
    opacity: 0.75,
    marginTop: 1,
    flexShrink: 1,
  },
  currentTimeIndicator: {
    position: "absolute",
    left: 0,
    right: 0,
    height: 24, // Increased to allow label to be visible
    marginTop: -12, // Center it on the actual time position
    flexDirection: "row",
    alignItems: "center",
    zIndex: 1000,
  },
  currentTimeLabelContainer: {
    backgroundColor: COLORS.red,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 12,
    marginLeft: 4,
    minWidth: 44,
    height: 20, // Explicit height for the pill
    alignItems: "center",
    justifyContent: "center",
    zIndex: 2,
  },
  currentTimeLabel: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "800",
  },
  currentTimeLine: {
    flex: 1,
    height: 2,
    backgroundColor: COLORS.red,
    borderRadius: 1,
  },
});

const locStyles = StyleSheet.create({
  valueBadge: {
    alignSelf: "flex-start",
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 4,
    marginTop: 3,
  },
  valueBadgeText: {
    fontSize: 8,
    fontWeight: "800",
    color: "#FFFFFF",
    letterSpacing: 0.3,
  },
  appSubtitle: {
    fontSize: 11,
    fontWeight: "500",
    opacity: 0.75,
    marginTop: 3,
    letterSpacing: 0.2,
  },
});
