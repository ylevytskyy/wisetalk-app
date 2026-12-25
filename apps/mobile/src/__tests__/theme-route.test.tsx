import { themes } from '@wisetalk/ui-tokens';
import { fireEvent } from '@testing-library/react-native';
import { renderRouter, screen } from 'expo-router/testing-library';
import { UnistylesRuntime } from 'react-native-unistyles';

import Layout from '../app/_layout';
import Theme from '../app/theme';

describe('theme demo route', () => {
  it('renders the WiseTalk start screen inside the root layout', async () => {
    renderRouter({ _layout: Layout, theme: Theme }, { initialUrl: '/theme' });

    expect(await screen.findByText('WiseTalk')).toBeTruthy();
  });

  it('colors the title and background from the light theme tokens', async () => {
    renderRouter({ _layout: Layout, theme: Theme }, { initialUrl: '/theme' });

    const title = await screen.findByTestId('themed-title');
    expect(title).toHaveStyle({ color: themes.light.colors.textPrimary });
    expect(screen.getByTestId('themed-root')).toHaveStyle({ backgroundColor: themes.light.colors.background });
  });

  it('switches the Unistyles theme to dark when the toggle is pressed', async () => {
    const setTheme = jest.spyOn(UnistylesRuntime, 'setTheme');
    renderRouter({ _layout: Layout, theme: Theme }, { initialUrl: '/theme' });

    fireEvent.press(await screen.findByTestId('theme-toggle'));

    expect(setTheme).toHaveBeenCalledTimes(1);
    expect(setTheme).toHaveBeenCalledWith('dark');
  });
});
