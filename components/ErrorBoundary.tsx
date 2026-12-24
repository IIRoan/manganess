import React from 'react';
import { Colors } from '@/constants/Colors';
import StateMessage from '@/components/StateMessage';
import { useTheme } from '@/hooks/useTheme';
import { errorLogService } from '@/services/errorLogService';

interface ErrorBoundaryState {
  hasError: boolean;
  error?: Error;
  errorInfo?: React.ErrorInfo;
}

interface ErrorBoundaryProps {
  children: React.ReactNode;
  fallback?: React.ComponentType<{
    error?: Error;
    resetError: () => void;
  }>;
}

class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  override componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('ErrorBoundary caught an error:', error, errorInfo);
    errorLogService.recordException(error, {
      source: 'react',
      data: { componentStack: errorInfo.componentStack },
    });
    this.setState({ error, errorInfo });
  }

  resetError = () => {
    this.setState({
      hasError: false,
    });
  };

  override render() {
    if (this.state.hasError) {
      const errorProps: { error?: Error } = this.state.error
        ? { error: this.state.error }
        : {};

      if (this.props.fallback) {
        const FallbackComponent = this.props.fallback;
        return (
          <FallbackComponent {...errorProps} resetError={this.resetError} />
        );
      }

      return (
        <DefaultErrorFallback {...errorProps} resetError={this.resetError} />
      );
    }

    return this.props.children;
  }
}

const DefaultErrorFallback: React.FC<{
  error?: Error;
  resetError: () => void;
}> = ({ error, resetError }) => {
  const { actualTheme } = useTheme();
  const colors = Colors[actualTheme];

  return (
    <StateMessage
      icon="alert-circle-outline"
      title="Something went wrong"
      message={error?.message || 'An unexpected error occurred'}
      action={{ label: 'Try Again', onPress: resetError }}
      style={{ flex: 1, backgroundColor: colors.background }}
    />
  );
};

export default ErrorBoundary;
