/**
 * In-app message types — aligned with dashboard and `@tappd/web-sdk` (duplicate for RN package independence).
 */

import type { CountdownSettings } from '../iamCountdown';
import type { ImageShape } from '../iamImageShape';
import type { IamDeliveredGame, IamGameStyleConfig, WheelBlockConfig } from '../iamGames';

export type { IamDeliveredGame, IamGameResult, IamGameShadow, IamGameStyleConfig, WheelBlockConfig } from '../iamGames';

export type InAppMessageType =
  | 'banner'
  | 'popup'
  | 'modal'
  | 'full_screen'
  | 'fullscreen'
  | 'notification';

export type BannerPosition = 'top' | 'bottom' | 'center';

export type AnimationType = 'slide' | 'fade' | 'none';

export type NotificationAnimationDirection = 'up' | 'down' | 'left' | 'right';

export type Alignment = 'left' | 'center' | 'right' | 'full' | 'justify';

export type BlockType =
  | 'image'
  | 'text'
  | 'button'
  | 'html'
  | 'row'
  | 'form'
  | 'input'
  | 'spacer'
  | 'countdown'
  | 'wheel'
  | 'scratch'
  | 'giftbox';

export interface SpacingConfig {
  padding?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  margin?: number;
  marginTop?: number;
  marginRight?: number;
  marginBottom?: number;
  marginLeft?: number;
}

export interface ImageBlockConfig extends SpacingConfig {
  url: string;
  alt?: string;
  /** Opens in the browser on tap. Doesn't count as a click on the message. */
  link?: string;
  width?: string;
  height?: string;
  alignment?: Alignment;
  /** Corner style; unset keeps square corners. */
  shape?: ImageShape;
  borderWidth?: number;
  borderColor?: string;
}

export interface TextBlockConfig extends SpacingConfig {
  content: string;
  alignment?: Alignment;
  fontSize?: string;
  fontWeight?: 'normal' | 'bold';
  color?: string;
}

export type ButtonActionType =
  | 'none'
  | 'close'
  | 'track_event'
  | 'update_profile'
  | 'link'
  /** Starts the message's game block (spin, open a random gift box, clear the scratch cover). */
  | 'play_game'
  /** Copies `[[game.code]]`; the label reads "Copied" for 2s. */
  | 'copy_code';

export interface ButtonAction {
  type: ButtonActionType;
  eventName?: string;
  eventProperties?: Record<string, any>;
  profileAttributes?: Record<string, string>;
  link?: string;
}

export interface ButtonBlockConfig extends SpacingConfig {
  text: string;
  link?: string;
  textColor?: string;
  backgroundColor?: string;
  /** CSS width (e.g. 'auto', '200px', '100%'). 'auto' is treated as unset in RN. */
  width?: string;
  linkBehavior?: 'deeplink' | 'in_app' | 'browser';
  alignment?: Alignment;
  action?: ButtonAction;
}

export interface HtmlBlockConfig extends SpacingConfig {
  content: string;
}

export interface SpacerBlockConfig extends SpacingConfig {
  height?: number;
  backgroundColor?: string;
  showDivider?: boolean;
}

export interface CountdownBlockConfig extends SpacingConfig, CountdownSettings {
  variant?: 'boxes' | 'plain';
  size?: 'sm' | 'md' | 'lg';
  alignment?: 'left' | 'center' | 'right';
  showLabels?: boolean;
  digitColor?: string;
  labelColor?: string;
  boxColor?: string;
  /** What shows at zero: a message (default), the timer at zero, or nothing. */
  expiredBehavior?: 'text' | 'zero' | 'hide';
  expiredText?: string;
}

export interface ScratchBlockConfig extends SpacingConfig, IamGameStyleConfig {
  width?: number;
  height?: number;
  coverColor?: string;
  coverImage?: string;
  coverText?: string;
  coverTextColor?: string;
  revealBackground?: string;
  revealTextColor?: string;
  /** Default '[[game.prize]]'. */
  revealText?: string;
  /** Share scratched before the rest clears, 0.2..0.9, default 0.5. */
  threshold?: number;
  borderRadius?: number;
  alignment?: 'left' | 'center' | 'right';
  // Styling v2 — all optional; missing = v1 look.
  /** Default 'rounded' (uses borderRadius). 'circle' uses the width for both sides. */
  shape?: 'rectangle' | 'rounded' | 'pill' | 'ticket' | 'circle';
  /** Stretch to the message width, keeping width:height. */
  fullWidth?: boolean;
  coverStyle?: 'solid' | 'gradient' | 'foil';
  /** Second gradient / foil color. */
  coverColor2?: string;
  coverPattern?: 'none' | 'dots' | 'stripes' | 'sparkle';
  /** Up to 4 chars (emoji) above the cover text. */
  coverIcon?: string;
  coverSubtext?: string;
  /** px 12..40; auto when unset. */
  coverTextSize?: number;
  /** px 0..8, default 0. */
  borderWidth?: number;
  borderColor?: string;
  borderStyle?: 'solid' | 'dashed';
  /** Background image of the prize side. */
  revealImage?: string;
  /** px 12..48; auto when unset. */
  revealTextSize?: number;
  /** Small line under the prize; tokens filled like revealText. */
  revealSubtext?: string;
  /** Code chip under the prize; tap to copy. */
  showCode?: boolean;
  /** 8% / 13% / 20% of the short side. */
  brushSize?: 'small' | 'medium' | 'large';
  /** Idle animation until the first scratch. */
  hint?: 'none' | 'shine' | 'swipe';
}

export interface GiftBoxBlockConfig extends SpacingConfig, IamGameStyleConfig {
  /** 2..6, default 3. */
  count?: number;
  /** px per box, default 84. */
  size?: number;
  boxColor?: string;
  ribbonColor?: string;
  revealTextColor?: string;
  alignment?: 'left' | 'center' | 'right';
  // Styling v2 — all optional; missing = v1 look.
  /** 2..6 colors cycled per box; overrides boxColor. */
  boxColors?: string[];
  boxMark?: 'none' | 'question' | 'number';
  /** Default '#FFFFFF'. */
  markColor?: string;
  /** Staggered per box. */
  idleAnimation?: 'none' | 'wiggle' | 'float' | 'pulse';
  /** px 4..40, default 12. */
  gap?: number;
  revealStyle?: 'text' | 'badge';
  /** Badge fill, default '#111827'. */
  revealBackground?: string;
  /** Code line in the badge. */
  showCode?: boolean;
  /** Fade unpicked boxes. Default true. */
  dimOthers?: boolean;
}

export interface RowBlockConfig {
  columns: number;
  cells: Block[][];
  pin?: 'none' | 'top' | 'bottom';
  backgroundColor?: string;
  borderWidth?: number;
  borderStyle?: 'none' | 'solid' | 'dashed' | 'dotted';
  borderColor?: string;
  borderRadius?: number;
  padding?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  margin?: number;
  marginTop?: number;
  marginRight?: number;
  marginBottom?: number;
  marginLeft?: number;
  gap?: number;
}

export type InputType =
  | 'text'
  | 'email'
  | 'tel'
  | 'number'
  | 'date'
  | 'textarea'
  | 'select'
  | 'radio'
  | 'checkbox'
  | 'checkbox_group'
  | 'multiselect';

export interface InputField extends SpacingConfig {
  id: string;
  label: string;
  name: string;
  type: InputType;
  placeholder?: string;
  required?: boolean;
  defaultValue?: string;
  options?: string[];
  pii?: boolean;
  validation?: {
    min?: number;
    max?: number;
    pattern?: string;
  };
}

export interface FormBlockConfig extends SpacingConfig {
  fields: InputField[];
  submitButtonText?: string;
  submitButtonTextColor?: string;
  submitButtonBackgroundColor?: string;
  submitButtonAlignment?: Exclude<Alignment, 'justify'>;
  submitButtonWidth?: string;
  submitAction?: {
    type: 'track_event' | 'update_profile' | 'both';
    eventName?: string;
    eventProperties?: Record<string, string>;
    profileAttributes?: Record<string, string>;
    mappedEventPropertiesOnly?: boolean;
    mappedProfileOnly?: boolean;
  };
  alignment?: Alignment;
  privacyNoticeHtml?: string;
  consentFieldId?: string;
}

export interface BlockConfig {
  image?: ImageBlockConfig;
  text?: TextBlockConfig;
  button?: ButtonBlockConfig;
  html?: HtmlBlockConfig;
  row?: RowBlockConfig;
  form?: FormBlockConfig;
  input?: InputField;
  spacer?: SpacerBlockConfig;
  countdown?: CountdownBlockConfig;
  wheel?: WheelBlockConfig;
  scratch?: ScratchBlockConfig;
  giftbox?: GiftBoxBlockConfig;
}

export interface Block {
  id: string;
  type: BlockType;
  order: number;
  config: BlockConfig;
}

export interface InAppMessagePage {
  id: string;
  name: string;
  blocks: Block[];
  settings?: {
    backgroundColor?: string;
    backgroundOpacity?: number;
    backgroundImage?: string;
    backgroundImageEnabled?: boolean;
    maxWidth?: string;
    borderRadius?: string;
    [key: string]: any;
  };
}

export interface MessageContainerSettings {
  displayType?: InAppMessageType;
  widthMode?: 'full' | 'custom';
  customWidth?: string;
  maxWidth?: string;
  maxWidthUnit?: 'px' | 'em' | '%';
  padding?: number;
  margin?: number;
  viewportPadding?: number;
  backgroundColor?: string;
  backgroundOpacity?: number;
  backgroundImage?: string;
  backgroundImageEnabled?: boolean;
  borderWidth?: number;
  borderStyle?: 'solid' | 'dashed' | 'dotted' | 'none';
  borderColor?: string;
  borderRadius?: number;
  showCloseButton?: boolean;
  closeButtonPosition?: 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';
  closeButtonStyle?: {
    size?: number;
    color?: string;
    icon?: string;
  };
  notificationAnimation?: NotificationAnimationDirection;
  notificationPosition?: 'top' | 'bottom' | 'left' | 'right';
}

export interface ContentSettings {
  defaultFontFamily?: string;
  customFonts?: string[];
  contentAlignment?: 'left' | 'center' | 'right';
  defaultFontSize?: string;
  defaultLineHeight?: string;
  defaultTextColor?: string;
}

export interface TriggerConfig {
  type: 'delay' | 'event' | 'page_visit' | 'immediate';
  delay?: {
    value: number;
    unit: 'seconds' | 'minutes' | 'hours';
  };
  eventName?: string;
  pagePath?: string;
  conditions?: any;
}

export interface ExpirationConfig {
  type: 'duration' | 'event' | 'never';
  duration?: {
    value: number;
    unit: 'minutes' | 'hours' | 'days';
  };
  eventName?: string;
  conditions?: any;
}

export interface InAppMessageConfig {
  messageType?: InAppMessageType;
  blocks?: Block[];
  pages?: InAppMessagePage[];
  position?: BannerPosition;
  animation?: AnimationType;
  backgroundColor?: string;
  dismissible?: boolean;
  closeButton?: boolean;
  showCloseButton?: boolean;
  showNavigationButtons?: boolean;
  /** Designed page buttons (renderers/PageNav.tsx). Without it the classic buttons show. */
  pageNavigation?: {
    style?: 'buttons' | 'arrows_dots' | 'dots' | 'progress' | 'steps' | 'sides' | 'links' | 'hidden';
    backLabel?: string;
    nextLabel?: string;
    doneLabel?: string;
    firstPage?: 'hide' | 'disable';
    lastPage?: 'done' | 'hide';
    shape?: 'pill' | 'rounded' | 'square';
    size?: 'sm' | 'md' | 'lg';
    spaceAbove?: number;
    colors?: { fill?: string; text?: string; outline?: string; ink?: string; dot?: string };
    useBrand?: boolean;
  };
  overlay?: boolean;
  overlayOpacity?: number;
  notificationAnimation?: NotificationAnimationDirection;
  notificationPosition?: 'top' | 'bottom' | 'left' | 'right';
  containerSettings?: MessageContainerSettings;
  contentSettings?: ContentSettings;
  triggerConfig?: TriggerConfig;
  expirationConfig?: ExpirationConfig;
  version?: string;
  /** Game prizes for wheel / scratch / giftbox blocks. `result` is set once played. */
  game?: IamDeliveredGame;
}

export interface InAppMessage {
  _id: string;
  workspaceId: string;
  journeyId: string;
  enrollmentId: string;
  stepId: string;
  customerId: string;
  config: InAppMessageConfig;
  triggerConfig?: TriggerConfig;
  expirationConfig?: ExpirationConfig;
  status: 'pending' | 'delivered' | 'expired' | 'dismissed';
  triggeredAt?: Date | string;
  expiresAt?: Date | string;
  deliveredAt?: Date | string;
  dismissedAt?: Date | string;
  createdAt?: Date | string;
  updatedAt?: Date | string;
  journeyRecurring?: boolean;
}
