Fixtures copied from `expo-template-bare-minimum@57.0.28` (0BSD): the files `expo prebuild` starts from
on Expo SDK 57. They pin the plugin tests to the real template. When the SDK is bumped, refresh them from
`npm pack expo-template-bare-minimum@sdk-<N>`; a failing test then means the template changed.

`reference-58.0.12.*` come from `expo-template-bare-minimum@58.0.12`, the first template that adopts the
UIScene life cycle natively. They are the independent expected values for `withIosScene`.
