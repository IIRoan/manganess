import { StyleSheet, Dimensions } from 'react-native';
import { Colors, ColorScheme } from '@/constants/Colors';

const CHAPTER_ITEM_HEIGHT = 70;

export default function getStyles(colorScheme: ColorScheme) {
  const colors = Colors[colorScheme];
  const { width: screenWidth, height: screenHeight } = Dimensions.get('window');

  const bottomSheetBg = colorScheme === 'dark' ? '#1A1A1A' : '#FFFFFF';
  const chapterItemBg = colorScheme === 'dark' ? '#2A2A2A' : '#F5F5F5';
  const controlsBg =
    colorScheme === 'dark'
      ? 'rgba(0, 0, 0, 0.85)'
      : 'rgba(255, 255, 255, 0.85)';

  return StyleSheet.create({
    modalOverlay: {
      ...StyleSheet.absoluteFill,
      backgroundColor: 'rgba(0,0,0,0.5)',
    },
    fallbackSheetContainer: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: bottomSheetBg,
      borderTopLeftRadius: 20,
      borderTopRightRadius: 20,
      padding: 24,
      paddingBottom: 32,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: -3 },
      shadowOpacity: 0.1,
      shadowRadius: 8,
      elevation: 8,
    },
    fallbackSheetHandle: {
      width: 40,
      height: 4,
      borderRadius: 2,
      backgroundColor: colors.text + '40',
      alignSelf: 'center',
      marginBottom: 12,
    },

    // Chapter List Modal Styles
    chapterListModalOverlay: {
      ...StyleSheet.absoluteFill,
      backgroundColor: 'rgba(0, 0, 0, 0.5)',
    },
    chapterListModalTouchLayer: {
      ...StyleSheet.absoluteFill,
    },
    chapterListContainer: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: bottomSheetBg,
      borderTopLeftRadius: 24,
      borderTopRightRadius: 24,
      paddingHorizontal: 20,
      maxHeight: '85%',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: -3 },
      shadowOpacity: 0.12,
      shadowRadius: 10,
      elevation: 8,
      flexDirection: 'column',
    },
    chapterListHeader: {
      paddingTop: 12,
      paddingBottom: 12,
    },
    chapterListHandle: {
      width: 40,
      height: 4,
      backgroundColor: colors.border,
      borderRadius: 2,
      alignSelf: 'center',
      marginBottom: 16,
    },
    chapterListTitle: {
      fontSize: 22,
      fontWeight: '700',
      color: colors.text,
      marginBottom: 8,
    },
    chapterListCurrent: {
      fontSize: 16,
      fontWeight: '600',
      color: colors.primary,
      marginBottom: 20,
      paddingBottom: 16,
      borderBottomWidth: 1,
      borderBottomColor: colors.border + '40',
    },
    chapterListContent: {
      paddingBottom: 8,
    },
    chapterListItemButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 12,
      paddingHorizontal: 12,
      marginBottom: 8,
      borderRadius: 10,
      backgroundColor: chapterItemBg,
      borderWidth: 1,
      borderColor: colors.border + '20',
    },
    chapterListItemCurrent: {
      backgroundColor: colors.primary + '15',
      borderColor: colors.primary + '40',
    },
    chapterListItemContent: {
      flex: 1,
    },
    chapterListItemNumber: {
      fontSize: 16,
      fontWeight: '600',
      color: colors.text,
      marginBottom: 4,
    },
    chapterListItemDate: {
      fontSize: 13,
      color: colors.text + '70',
    },
    chapterListItemIndicator: {
      width: 3,
      height: 36,
      backgroundColor: colors.primary,
      borderRadius: 2,
      marginLeft: 12,
    },
    chapterListItemUnread: {
      width: 3,
      height: 36,
      backgroundColor: colors.text + '15',
      borderRadius: 2,
      marginLeft: 12,
    },
    chapterListCloseButton: {
      paddingVertical: 14,
      paddingHorizontal: 12,
      backgroundColor: colors.primary,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 8,
      marginBottom: 24,
      marginHorizontal: 12,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.15,
      shadowRadius: 4,
      elevation: 4,
    },
    chapterListCloseButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: colors.onPrimary,
    },
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    webViewContainer: {
      flex: 1,
    },
    webView: {
      flex: 1,
    },
    loadingContainer: {
      position: 'absolute',
      left: 0,
      right: 0,
      top: 0,
      bottom: 0,
      alignItems: 'center',
      justifyContent: 'center',
    },
    errorContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: 28,
    },
    errorIconWrap: {
      marginBottom: 16,
      opacity: 0.95,
    },
    errorTitle: {
      fontSize: 22,
      fontWeight: '700',
      textAlign: 'center',
      color: colors.text,
      marginBottom: 10,
    },
    errorMessage: {
      fontSize: 15,
      lineHeight: 22,
      textAlign: 'center',
      color: colors.text + 'B3',
      marginBottom: 8,
      maxWidth: 340,
    },
    errorText: {
      fontSize: 18,
      textAlign: 'center',
      color: colors.error,
    },
    errorActions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'center',
      alignItems: 'center',
      gap: 12,
      marginTop: 24,
    },
    chapterBackButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingVertical: 12,
      paddingHorizontal: 20,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
    },
    chapterBackButtonText: {
      color: colors.text,
      fontSize: 16,
      fontWeight: '600',
    },
    chapterRetryButton: {
      paddingVertical: 12,
      paddingHorizontal: 28,
      borderRadius: 12,
      backgroundColor: colors.primary,
    },
    chapterRetryButtonText: {
      color: colors.onPrimary,
      fontSize: 16,
      fontWeight: '600',
    },

    resumePill: {
      position: 'absolute',
      alignSelf: 'center',
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      height: 40,
      paddingLeft: 14,
      paddingRight: 6,
      borderRadius: 20,
      backgroundColor: colorScheme === 'dark' ? '#1C1C1C' : colors.card,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      zIndex: 130,
    },
    resumePillText: {
      color: colors.text,
      fontSize: 13,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    resumePillDivider: {
      width: StyleSheet.hairlineWidth,
      height: 18,
      backgroundColor: colors.border,
    },
    resumePillCancel: {
      width: 28,
      height: 28,
      borderRadius: 14,
      alignItems: 'center',
      justifyContent: 'center',
    },

    // Failed pages banner (per-image load failures)
    failedPagesBanner: {
      position: 'absolute',
      left: 16,
      right: 16,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      backgroundColor: colors.card,
      borderRadius: 12,
      paddingVertical: 10,
      paddingHorizontal: 14,
      borderWidth: 1,
      borderColor: colors.border,
      zIndex: 145,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.15,
      shadowRadius: 4,
      elevation: 6,
    },
    failedPagesBannerText: {
      flex: 1,
      color: colors.text,
      fontSize: 14,
    },
    failedPagesRetryButton: {
      backgroundColor: colors.primary,
      borderRadius: 8,
      paddingVertical: 6,
      paddingHorizontal: 14,
    },
    failedPagesRetryText: {
      color: colors.onPrimary,
      fontSize: 14,
      fontWeight: '600',
    },

    // Controls styles
    controlsWrapper: {
      position: 'absolute',
      left: 0,
      right: 0,
      top: 0,
      zIndex: 100,
    },
    controls: {
      backgroundColor: controlsBg,
    },
    controlsContent: {
      paddingHorizontal: 16,
      paddingVertical: 12,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    leftControls: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 16,
    },
    backButton: {
      padding: 8,
      borderRadius: 20,
      backgroundColor: colors.text + '10',
    },
    titleContainer: {
      flex: 1,
    },
    chapterRow: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    titleText: {
      fontSize: 16,
      fontWeight: '600',
      color: colors.text,
      marginTop: 2,
    },
    chapterText: {
      fontSize: 14,
      fontWeight: '500',
      color: colors.text + '99',
    },
    pageIndicator: {
      fontSize: 12,
      fontWeight: '400',
      color: colors.primary,
    },
    menuIcon: {
      marginLeft: 6,
    },
    rightControls: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.text + '10',
      borderRadius: 20,
      marginLeft: 16,
    },
    navigationButton: {
      padding: 12,
    },
    navigationButtonLeft: {
      borderRightWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border + '20',
    },
    navigationButtonRight: {
      borderLeftWidth: 0,
    },
    disabledButton: {
      opacity: 0.3,
    },

    bottomSheetBackground: {
      backgroundColor: bottomSheetBg,
      borderTopLeftRadius: 20,
      borderTopRightRadius: 20,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: -3 },
      shadowOpacity: 0.1,
      shadowRadius: 8,
      elevation: 8,
    },
    bottomSheetIndicator: {
      backgroundColor: colors.text + '40',
      width: 40,
      height: 4,
      borderRadius: 2,
    },
    bottomSheetContent: {
      padding: 24,
      paddingBottom: 120,
    },
    bottomSheetTitle: {
      fontSize: 24,
      fontWeight: '700',
      color: colors.text,
      marginBottom: 8,
    },
    currentChapterTitle: {
      fontSize: 16,
      fontWeight: '500',
      color: colors.primary,
      marginBottom: 24,
      paddingBottom: 16,
      borderBottomWidth: 1,
      borderBottomColor: colors.border + '40',
    },
    chapterItem: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      height: CHAPTER_ITEM_HEIGHT,
      paddingVertical: 8,
      paddingHorizontal: 16,
      marginBottom: 8,
      borderRadius: 8,
      backgroundColor: chapterItemBg,
      borderWidth: 1,
      borderColor: colors.border + '20',
    },
    currentChapter: {
      backgroundColor: colors.primary + '15',
      borderColor: colors.primary + '30',
    },
    chapterItemLeft: {
      flex: 1,
      marginRight: 16,
    },
    chapterNumber: {
      fontSize: 18,
      fontWeight: '600',
      color: colors.text,
      marginBottom: 4,
    },
    chapterDate: {
      fontSize: 14,
      color: colors.text + '80',
    },
    chapterProgress: {
      fontSize: 14,
      color: colors.primary,
      fontWeight: '500',
    },
    readIndicator: {
      width: 3,
      height: 40,
      backgroundColor: colors.primary,
      borderRadius: 2,
    },
    unreadIndicator: {
      width: 3,
      height: 40,
      backgroundColor: colors.text + '20',
      borderRadius: 2,
    },
    bottomSheetContainer: {
      flex: 1,
    },

    // Downloaded chapter styles - Manhwa (continuous scrolling)
    manhwaImagesContainer: {
      flexGrow: 1,
      paddingVertical: 0,
      paddingHorizontal: 0,
    },
    manhwaImageContainer: {
      width: screenWidth,
      marginBottom: 0,
      position: 'relative',
    },
    manhwaImageLoader: {
      position: 'absolute',
      top: '50%',
      left: '50%',
      transform: [{ translateX: -12 }, { translateY: -12 }],
      backgroundColor: colors.background + 'CC',
      borderRadius: 20,
      padding: 8,
    },
    manhwaImage: {
      width: screenWidth,
      // Height will be set dynamically by the component
    },

    // Downloaded chapter styles - Manga (page-by-page)
    mangaPageContainer: {
      width: screenWidth,
      height: screenHeight,
      justifyContent: 'center',
      alignItems: 'center',
    },
    mangaImage: {
      width: screenWidth,
      height: screenHeight,
    },

    // Loading text style
    loadingText: {
      marginTop: 16,
      fontSize: 16,
      color: colors.text,
      textAlign: 'center',
    },

    chapterEndSpacer: {
      height: screenHeight * 0.1, // 10% of screen height for better UX
    },

    readerProgressTrack: {
      position: 'absolute',
      left: 0,
      right: 0,
      height: 4,
      backgroundColor:
        colorScheme === 'dark'
          ? 'rgba(255, 255, 255, 0.28)'
          : 'rgba(0, 0, 0, 0.22)',
      zIndex: 140,
    },
    readerProgressFill: {
      height: '100%',
      borderRadius: 2,
    },
    readerDimOverlay: {
      ...StyleSheet.absoluteFill,
      zIndex: 120,
    },
  });
}
