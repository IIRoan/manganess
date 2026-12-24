import { fireEvent, render, screen } from '@testing-library/react-native';
import { BackHandler } from 'react-native';
import * as Reanimated from 'react-native-reanimated';

import Alert from '../Alert';

jest.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('react').useEffect(effect, [effect]),
}));

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(),
  selectionAsync: jest.fn(),
  ImpactFeedbackStyle: { Light: 'light' },
}));

jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'light' }),
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

it("closes on Android's Back button, and only while it is open", () => {
  const remove = jest.fn();
  const listen = jest
    .spyOn(BackHandler, 'addEventListener')
    .mockReturnValue({ remove });
  const onClose = jest.fn();
  const sheet = (visible: boolean) => (
    <Alert
      visible={visible}
      title="Title"
      onClose={onClose}
      options={[]}
      type="confirm"
    />
  );

  const { rerender } = render(sheet(false));
  expect(listen).not.toHaveBeenCalled();

  rerender(sheet(true));
  expect(listen.mock.lastCall?.[1]({} as never)).toBe(true);
  expect(onClose).toHaveBeenCalledTimes(1);

  rerender(sheet(false));
  expect(remove).toHaveBeenCalledTimes(listen.mock.calls.length);
});

it('runs the action once when tapped again while it closes', () => {
  const onPress = jest.fn();
  const sheet = (visible: boolean) => (
    <Alert
      visible={visible}
      title="Title"
      onClose={jest.fn()}
      options={[{ text: 'Delete', onPress }]}
      type="confirm"
    />
  );
  const { rerender } = render(sheet(true));
  fireEvent.press(screen.getByText('Delete'));

  // The closing animation never ends, so the button stays on screen.
  const withTiming = jest
    .spyOn(Reanimated, 'withTiming')
    .mockImplementation(((value: number) => value) as never);
  rerender(sheet(false));
  fireEvent.press(screen.getByText('Delete'));
  withTiming.mockRestore();

  expect(onPress).toHaveBeenCalledTimes(1);
});
