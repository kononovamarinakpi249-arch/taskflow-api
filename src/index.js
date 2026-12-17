import { handleApi } from './d1-api.js';

export default {
  async fetch(request, env) {
    return handleApi(request, env);
  },
};