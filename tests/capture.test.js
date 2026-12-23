import { runSuites } from './helpers/test-runner.js';
import { runModelTests } from './capture/model.test.js';
import { runControllerTests } from './capture/controller.test.js';
import { runVueTests } from './capture/vue.test.js';

await runSuites({
    model: runModelTests,
    controller: runControllerTests,
    vue: runVueTests
});
