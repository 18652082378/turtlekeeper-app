# iOS 1.2.6 (152)

Emergency launch compatibility fix following build 151. Built from the frozen 151 source plus the Scene lifecycle fix; 149/150/151 remain frozen.

Native diagnostic: https://github.com/18652082378/turtlekeeper-app/actions/runs/48269649248

The baseline job succeeds only when it reproduces the specific missing-Scene native assertion. The candidate job succeeds only when the app remains running. This does not prove all five reported users share the same root cause, since their OS versions are unknown.

Final native UI/compatibility checks and local full mobile gate are pending. No device smoothness claim or production deployment yet.
