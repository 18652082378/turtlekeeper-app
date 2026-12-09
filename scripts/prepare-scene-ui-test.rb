# Add an isolated UI test target only on the disposable CI checkout. The
# release project remains unchanged. xcodeproj is supplied by CocoaPods there.
require 'xcodeproj'
require 'fileutils'
project_path = 'ios/App/App.xcodeproj'
project = Xcodeproj::Project.open(project_path)
app = project.targets.find { |target| target.name == 'App' }
raise 'Missing App target' unless app
name = 'SceneStartupUITests'
raise 'UI test target already present' if project.targets.any? { |target| target.name == name }
FileUtils.mkdir_p("ios/App/#{name}")
FileUtils.cp("scripts/fixtures/#{name}.swift", "ios/App/#{name}/#{name}.swift")
target = project.new_target(:ui_test_bundle, name, :ios, '15.0')
target.add_dependency(app)
group = project.main_group.new_group(name, name)
source = group.new_file("#{name}.swift")
target.source_build_phase.add_file_reference(source)
target.build_configurations.each do |config|
  config.build_settings.merge!({
    'PRODUCT_NAME' => name,
    'PRODUCT_BUNDLE_IDENTIFIER' => 'com.turtlekeeper.sceneuitests',
    'GENERATE_INFOPLIST_FILE' => 'YES', 'SWIFT_VERSION' => '5.0',
    'TEST_TARGET_NAME' => 'App', 'CODE_SIGNING_ALLOWED' => 'NO',
    'TARGETED_DEVICE_FAMILY' => '1,2'
  })
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.add_test_target(target)
scheme.set_launch_target(app)
scheme.save_as(project_path, name)
