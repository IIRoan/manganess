import { render } from '@testing-library/react-native';
import CustomColorPicker from '../CustomColorPicker';
import OnboardingScreen from '@/app/onboarding';
import { Colors } from '@/constants/Colors';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn() }),
  usePathname: () => '/onboarding',
}));
jest.mock('@/services/settingsService', () => ({
  setOnboardingCompleted: jest.fn(),
}));
jest.mock('@/hooks/useMarkInteractive', () => ({
  useMarkInteractive: jest.fn(),
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'dark', setTheme: jest.fn() }),
}));

it('names the colour picker controls and the chosen colour', () => {
  const { getByRole } = render(
    <CustomColorPicker
      visible
      onClose={jest.fn()}
      onColorSelected={jest.fn()}
      initialColor="#008000"
      colors={Colors.light}
    />
  );
  expect(getByRole('button', { name: 'Close' })).toBeTruthy();
  expect(getByRole('button', { name: 'Green', selected: true })).toBeTruthy();
  expect(getByRole('button', { name: 'Jade', selected: false })).toBeTruthy();
  expect(getByRole('button', { name: 'Apply' })).toBeTruthy();
});

it('names the chosen theme on the welcome screen', () => {
  const { getByRole } = render(<OnboardingScreen />);
  expect(getByRole('button', { name: 'Dark', selected: true })).toBeTruthy();
  expect(getByRole('button', { name: 'Light', selected: false })).toBeTruthy();
  expect(getByRole('button', { name: 'Get Started' })).toBeTruthy();
});
