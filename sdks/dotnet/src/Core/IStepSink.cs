namespace KhonLabs.VittasSdk.Core;

/// <summary>Takes the steps that are ready to be sent. Called while the request holds its lock, so it must not wait.</summary>
internal interface IStepSink
{
    /// <param name="step">It never changes after this.</param>
    /// <param name="isEntry">
    /// A trace without a few of its steps is worth more than one without its request.
    /// </param>
    void Add(Step step, bool isEntry);
}
