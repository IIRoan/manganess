import { fireEvent, render } from '@testing-library/react-native';
import NotFoundScreen from '../+not-found';

const mockReplace = jest.fn();

jest.mock('expo-router', () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ replace: mockReplace }),
}));
jest.mock('@/hooks/useMarkInteractive', () => ({
  useMarkInteractive: jest.fn(),
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ actualTheme: 'dark' }),
}));

it('leads back to the home page from an unknown address', () => {
  const view = render(<NotFoundScreen />);
  expect(view.getByText('Page not found')).toBeTruthy();
  fireEvent.press(view.getByText('Go to Home'));
  expect(mockReplace).toHaveBeenCalledWith('/');
});
