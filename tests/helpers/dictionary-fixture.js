// Keep the API object so modules that captured it also see this isolated vocabulary.
export async function withFreshDictionary(run) {
    const dictionary = window.OcrDictionary;
    const previous = { load: dictionary.load, resolve: dictionary.resolve };
    Object.assign(dictionary, dictionary.create());
    try {
        return await run(dictionary);
    } finally {
        Object.assign(dictionary, previous);
    }
}
